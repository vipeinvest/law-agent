import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { allowancesIn, allowancesOf } from '@/domain/allowances';
import { shiftNetMinutes } from '@/domain/budget';
import { costReport, dayKey, type CostReport, type MinutesByDay } from '@/domain/costs';
import { countsAsWork, workedByDay } from '@/domain/rules';
import { addDays, eachDay, toISODate } from '@/domain/time';
import type { TimeEntry } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { inTx } from './locks';
import { orgRules, type OrgRow, type UserRow } from './org';
import { isForgotten } from './open-points';
import { listOrgAbsences, listOrgEntries, recordsTime, toEntry, type TimerRow } from './repo';
import { listPublishedShifts, listShifts } from './repo-v2';
import { isBooked, shiftTimes } from './roster';

export interface Department {
  id: string;
  name: string;
  costCenter: string | null;
  /** EUR per week */
  weeklyBudget: number | null;
}
interface Row {
  id: string;
  name: string;
  cost_center: string | null;
  weekly_budget: number | null;
}
const toDepartment = (r: Row): Department => ({ id: r.id, name: r.name, costCenter: r.cost_center, weeklyBudget: r.weekly_budget === null ? null : r.weekly_budget / 100 });

export async function listDepartments(db: DbClient, orgId: string): Promise<Department[]> {
  const { rows } = await db.query<Row>(`select id, name, cost_center, weekly_budget from zt_departments where org_id = $1 order by lower(name)`, [orgId]);
  return rows.map(toDepartment);
}

/** The departments these people belong to, and the one that is asked for if it is among them. */
export function departmentsOf(all: Department[], people: Array<Pick<UserRow, 'department_id'>>, asked?: string): { departments: Department[]; department: string | null } {
  const departments = all.filter((d) => people.some((u) => u.department_id === d.id));
  return { departments, department: departments.find((d) => d.id === asked)?.id ?? null };
}

export async function assertDepartment(db: DbClient, orgId: string, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const { rows } = await db.query(`select 1 from zt_departments where org_id = $1 and id = $2`, [orgId, id]);
  if (!rows.length) throw new ApiError(400, 'Abteilung nicht gefunden.');
}

/** Runs a change of people that may put them into a department somebody else is deleting right now. */
export async function withDepartment<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const { code, constraint, message } = e as { code?: string; constraint?: string; message?: string };
    if (code === '23503' && `${constraint} ${message}`.includes('department')) throw new ApiError(409, 'Diese Abteilung wurde gerade gelöscht. Bitte die Seite neu laden.');
    throw e;
  }
}

/** With an id only what is to change: a page opened earlier undoes nothing that was saved since. */
export const departmentSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  costCenter: z.string().trim().max(40).nullable().optional(),
  weeklyBudget: z.number().min(0).max(10_000_000).nullable().optional(),
  add: z.array(z.string().uuid()).max(2000).default([]),
  remove: z.array(z.string().uuid()).max(2000).default([]),
}).refine((d) => d.id || d.name, { message: 'Bitte einen Namen angeben.', path: ['name'] });

export async function saveDepartment(db: Db, s: Session, actor: AuditActor, b: z.output<typeof departmentSchema>): Promise<Department> {
  const taken = (name: string) => new ApiError(409, `Die Abteilung „${name}“ gibt es schon.`);
  return inTx(db, async (c) => {
    const before = b.id ? (await c.query<Row>(`select id, name, cost_center, weekly_budget from zt_departments where org_id = $1 and id = $2 for update`, [s.org.id, b.id])).rows[0] : null;
    if (b.id && !before) throw new ApiError(404, 'Abteilung nicht gefunden.');
    const name = b.name ?? before!.name;
    const costCenter = b.costCenter === undefined ? (before?.cost_center ?? null) : b.costCenter || null;
    const budget = b.weeklyBudget === undefined ? (before?.weekly_budget ?? null) : Math.round((b.weeklyBudget ?? 0) * 100) || null;
    const values = [s.org.id, name, costCenter, budget];
    const cols = 'returning id, name, cost_center, weekly_budget';
    const { rows } = b.id
      ? await c.query<Row>(`update zt_departments set name = $2, cost_center = $3, weekly_budget = $4, updated_at = now() where org_id = $1 and id = $5 and not exists (select 1 from zt_departments d where d.org_id = $1 and lower(d.name) = lower($2) and d.id <> $5) ${cols}`, [...values, b.id])
      : await c.query<Row>(`insert into zt_departments (org_id, name, cost_center, weekly_budget) values ($1,$2,$3,$4) on conflict (org_id, lower(name)) do nothing ${cols}`, values);
    const saved = rows[0];
    if (!saved) throw taken(name);
    const added = await c.query<{ name: string }>(`update zt_users set department_id = $3, updated_at = now() where org_id = $1 and id = any($2::uuid[]) and deleted_at is null and department_id is distinct from $3 returning name`, [s.org.id, b.add, saved.id]);
    const removed = await c.query<{ name: string }>(`update zt_users set department_id = null, updated_at = now() where org_id = $1 and id = any($2::uuid[]) and department_id = $3 returning name`, [s.org.id, b.remove, saved.id]);
    await audit(c, actor, s.org.id, b.id ? 'department.update' : 'department.create', 'department', saved.id, before, { ...saved, ...(added.rows.length ? { people_added: added.rows.map((r) => r.name) } : {}), ...(removed.rows.length ? { people_removed: removed.rows.map((r) => r.name) } : {}) });
    return toDepartment(saved);
  }).catch((e) => {
    throw e?.code === '23505' ? taken(b.name ?? '') : e; // two at the same time
  });
}

/** The people stay, without a department. */
export async function removeDepartment(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  await inTx(db, async (c) => {
    // an allowance only for it would end without a word
    const { rows: org } = await c.query<Pick<OrgRow, 'settings'>>(`select settings from zt_orgs where id = $1 for share`, [s.org.id]);
    const used = allowancesIn(allowancesOf(org[0].settings)).find((r) => r.departmentId === id);
    if (used) throw new ApiError(409, `Für diese Abteilung gibt es die Zulage „${used.label}“. Bitte zuerst dort „Für wen“ ändern oder sie löschen: unter Export bei „Zulagen und Prämien“, „Aus den Zeiten berechnen“.`);
    // whoever copies or changes open shifts of this department holds them first, too
    await c.query(`select 1 from zt_shifts where org_id = $1 and department_id = $2 order by id for update`, [s.org.id, id]);
    const { rows } = await c.query<Row>(`delete from zt_departments where org_id = $1 and id = $2 returning id, name, cost_center, weekly_budget`, [s.org.id, id]);
    if (rows[0]) await audit(c, actor, s.org.id, 'department.delete', 'department', id, rows[0], null);
  });
}

/** Budget of the whole company in EUR per week, set in the planner. */
export const companyBudget = (org: OrgRow): number | null => Number((org.settings as { laborBudgetWeekly?: number | null } | null)?.laborBudgetWeekly ?? 0) || null;
/** EUR per hour, 0 for somebody who costs nothing; null = not known */
export const hourlyRate = (u: Pick<UserRow, 'employment'>): number | null => u.employment?.hourlyCost ?? null;

type CostUser = Pick<UserRow, 'id' | 'name' | 'role' | 'active' | 'department_id' | 'employment'> & { deleted_at: string | null };

/**
 * Labour costs of these days by department, by the rates and departments of today. Only for admins and owners.
 * Past days count with the plan people knew, days to come with the plan of the managers, drafts included.
 */
export async function laborCosts(db: DbClient, org: OrgRow, from: string, to: string, today: string): Promise<CostReport> {
  const rules = orgRules(org);
  const tz = org.time_zone;
  const now = new Date().toISOString();
  const [departments, known, current, entries, absences, clocks, users] = [
    await listDepartments(db, org.id),
    await listPublishedShifts(db, org.id, from, to),
    await listShifts(db, org.id, from, to),
    // the days around belong to it: a shift over midnight may have its break on the other day
    (await listOrgEntries(db, org.id, addDays(from, -1), addDays(to, 1))).map(toEntry),
    (await listOrgAbsences(db, org.id, from, to, 'approved')).filter((a) => !a.half_day),
    (await db.query<TimerRow>(`select * from zt_timers where org_id = $1`, [org.id])).rows.filter((t) => t.type !== 'oncall' && !isForgotten(t)),
    // also people who have left: their hours were paid for
    (await db.query<CostUser>(`select id, name, role, active, department_id, employment, deleted_at from zt_users where org_id = $1 order by name`, [org.id])).rows,
  ];
  const [plan, worked, unbooked, away]: MinutesByDay[] = [new Map(), new Map(), new Map(), new Map()];
  const add = (to: MinutesByDay, id: string, date: string, minutes: number) => {
    const days = to.get(id) ?? new Map<string, number>();
    to.set(id, days.set(date, (days.get(date) ?? 0) + minutes));
  };
  const byPerson = <T>(list: T[], idOf: (x: T) => string) => {
    const out = new Map<string, T[]>();
    for (const x of list) {
      const own = out.get(idOf(x));
      if (own) own.push(x);
      else out.set(idOf(x), [x]);
    }
    return out;
  };
  const running = new Set(clocks.map((t) => dayKey(t.user_id, toISODate(t.started_at, tz))));
  const ahead = current.filter((x) => x.date >= today);
  const moved = new Set(ahead.map((x) => x.id));
  const shiftsOf = byPerson([...known.filter((x) => x.date < today && !moved.has(x.id)), ...ahead], (x) => x.user_id);
  const entriesOf = byPerson<TimeEntry>(entries, (e) => e.userId);
  const absencesOf = byPerson(absences, (a) => a.user_id);
  for (const u of users) {
    const own = entriesOf.get(u.id) ?? [];
    if (own.length) worked.set(u.id, workedByDay(own, rules));
    if (u.deleted_at) continue; // anonymised: what was planned says nothing any more
    const booked = own.filter((e) => countsAsWork(e, rules)).map((e) => ({ ...e, type: 'work' as const }));
    const inPlanner = u.active && u.role !== 'payroll' && recordsTime(u);
    const shifts = (shiftsOf.get(u.id) ?? []).filter((x) => x.date < today || inPlanner);
    for (const x of shifts) {
      const minutes = shiftNetMinutes({ start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes });
      if ((absencesOf.get(u.id) ?? []).some((a) => a.date_from <= x.date && a.date_to >= x.date)) {
        add(away, u.id, x.date, minutes);
        continue;
      }
      add(plan, u.id, x.date, minutes);
      if (x.date >= today) continue;
      if (shiftTimes(x, tz).endAt > now) running.add(dayKey(u.id, x.date));
      else if (!isBooked(x, shifts, booked, tz)) add(unbooked, u.id, x.date, minutes);
    }
  }
  return costReport({ people: users.map((u) => ({ id: u.id, name: u.name, departmentId: u.department_id, rate: hourlyRate(u), gone: !!u.deleted_at })), departments, plan, worked, unbooked, away, running, days: Array.from(eachDay(from, to)), today, weeklyBudget: companyBudget(org) });
}
