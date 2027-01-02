import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { allowancesIn, allowancesOf, extraMinutes, type Piece } from '@/domain/allowances';
import { shiftNetMinutes } from '@/domain/budget';
import { contractOn } from '@/domain/contract';
import { costReport, dayKey, type CostReport, type MinutesByDay } from '@/domain/costs';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { countsAsWork, workedByDay } from '@/domain/rules';
import { addDays, eachDay, toISODate } from '@/domain/time';
import { departmentAt, placesOf } from '@/domain/places';
import { contractAt } from '@/domain/stays';
import type { EntryLocation, ISODate, TimeEntry } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { inTx } from './locks';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { isForgotten } from './open-points';
import { listOrgAbsences, listOrgEntries, recordsTime, toEntry, type TimerRow } from './repo';
import { listPublishedShifts, listShifts, type ShiftRow } from './repo-v2';
import { isBooked, shiftTimes } from './roster';
import { netOf } from './work-ahead';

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
  return rows.sort(byName).map(toDepartment);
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
    const { rows: org } = await c.query<Pick<OrgRow, 'settings'>>(`select settings from zt_orgs where id = $1 for no key update`, [s.org.id]);
    const used = allowancesIn(allowancesOf(org[0].settings)).find((r) => r.departmentId === id);
    if (used) throw new ApiError(409, `Für diese Abteilung gibt es die Zulage „${used.label}“. Bitte zuerst dort „Für wen“ ändern oder sie löschen: unter Export bei „Zulagen und Prämien“, „Aus den Zeiten berechnen“.`);
    // whoever copies or changes open shifts of this department holds them first, too
    await c.query(`select 1 from zt_shifts where org_id = $1 and department_id = $2 order by id for update`, [s.org.id, id]);
    const { rows } = await c.query<Row>(`delete from zt_departments where org_id = $1 and id = $2 returning id, name, cost_center, weekly_budget`, [s.org.id, id]);
    // places of work that belonged to it belong to none
    const { departments, ...places } = (org[0].settings as { places?: { departments?: Record<string, string> } } | null)?.places ?? {};
    const left = Object.entries(departments ?? {}).filter(([, d]) => d !== id);
    if (departments) await c.query(`update zt_orgs set settings = settings || jsonb_build_object('places', $2::jsonb), updated_at = now() where id = $1`, [s.org.id, JSON.stringify({ ...places, ...(left.length && { departments: Object.fromEntries(left) }) })]);
    // nobody is needed there any more
    const { staffing } = (org[0].settings ?? {}) as { staffing?: Array<{ departmentId: string | null }> };
    if (staffing?.some((r) => r.departmentId === id)) await c.query(`update zt_orgs set settings = settings || jsonb_build_object('staffing', $2::jsonb) where id = $1`, [s.org.id, JSON.stringify(staffing.filter((r) => r.departmentId !== id))]);
    if (rows[0]) await audit(c, actor, s.org.id, 'department.delete', 'department', id, rows[0], null);
  });
}

/** Budget of the whole company in EUR per week, set in the planner. */
export const companyBudget = (org: OrgRow): number | null => Number((org.settings as { laborBudgetWeekly?: number | null } | null)?.laborBudgetWeekly ?? 0) || null;
/** EUR per hour, 0 for somebody who costs nothing; null = not known */
export const hourlyRate = (u: Pick<UserRow, 'employment'>): number | null => u.employment?.hourlyCost ?? null;

/** Which department a shift counts for: that of its place, else the one it was given from, else that of the person. */
export function worksFor(org: Pick<OrgRow, 'settings'>, departments: Array<Pick<Department, 'id'>>): (x: { location: EntryLocation; department_id?: string | null }, home?: string | null) => string | null {
  const places = placesOf(org.settings);
  const known = (id: string | null | undefined) => (departments.some((d) => d.id === id) ? id! : null);
  return (x, home) => known(departmentAt(places, x.location)) ?? known(x.department_id) ?? known(home);
}

/** The department of a day; as far as is known, the one of today. */
export const departmentOn = (u: Pick<UserRow, 'department_id' | 'department_history'>, date: ISODate): string | null => (u.department_history ?? []).find((h) => date < h.until)?.id ?? u.department_id;

type CostUser = Pick<UserRow, 'id' | 'name' | 'role' | 'active' | 'department_id' | 'department_history' | 'employment'> & { deleted_at: string | null };

/** A shift as a piece of work. */
export const pieceOf = (x: Pick<ShiftRow, 'date' | 'start_time' | 'end_time' | 'break_minutes' | 'location'>, tz: string): Piece => ({ date: x.date, location: x.location, breakMinutes: x.break_minutes, ...shiftTimes(x, tz) });
/** What the surcharges of the company add to work of a person, as minutes at their rate; nothing where the salary covers them or with a free contract. `null`: a shift nobody has yet. */
export function surchargeOf(org: OrgRow, years: number[]): (u: Pick<UserRow, 'department_id' | 'department_history' | 'employment'> | null, x: Piece, department?: string | null) => number {
  const all = allowancesOf(org.settings);
  if (!all.some((r) => r.percent)) return () => 0;
  const rules = orgRules(org);
  const holidays = holidayMap([years[0] - 1, ...years, years.at(-1)! + 1], rules.extraHolidays);
  const context = { tz: org.time_zone, travelIsWork: rules.travelCountsAsWork, holidayFactor: (d: string) => holidays.get(d)?.factor ?? 0, night: { start: rules.nightStart, end: rules.nightEnd }, places: placesOf(org.settings) };
  const covered = (u: Pick<UserRow, 'employment'>, date: string) => {
    const emp = contractAt(userEmployment(u, rules), date);
    return emp.freelance || contractOn(emp, date).allIn;
  };
  return (u, x, department = null) => (u && covered(u, x.date) ? 0 : extraMinutes(all, x, { ...context, department: u ? departmentOn(u, x.date) : department }));
}

/**
 * Labour costs of these days by the department worked for, by the rates and departments of today. Only for admins and owners.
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
    (await db.query<CostUser>(`select id, name, role, active, department_id, department_history, employment, deleted_at from zt_users where org_id = $1 order by name`, [org.id])).rows.sort(byName),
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
  const department = worksFor(org, departments);
  const surcharge = surchargeOf(org, yearsInRange(from, to));
  const extra = { plan: new Map() as MinutesByDay, worked: new Map() as MinutesByDay };
  // the minutes of a person stand under a key for each department they worked for
  const keyOf = (u: CostUser, id: string | null) => `${u.id}|${id ?? ''}`;
  const running = new Set(clocks.map((t) => dayKey(t.user_id, toISODate(t.started_at, tz))));
  const ahead = current.filter((x) => x.date >= today);
  const moved = new Set(ahead.map((x) => x.id));
  const shiftsOf = byPerson([...known.filter((x) => x.date < today && !moved.has(x.id)), ...ahead], (x) => x.user_id);
  const entriesOf = byPerson<TimeEntry>(entries, (e) => e.userId);
  const absencesOf = byPerson(absences, (a) => a.user_id);
  for (const u of users) {
    const own = entriesOf.get(u.id) ?? [];
    const booked = own.filter((e) => countsAsWork(e, rules)).map((e) => ({ ...e, type: 'work' as const }));
    const inPlanner = u.active && u.role !== 'payroll' && recordsTime(u);
    const shifts = (shiftsOf.get(u.id) ?? []).filter((x) => x.date < today || inPlanner);
    const withOthers = (x: ShiftRow): Piece => ({ ...pieceOf(x, tz), others: shifts.filter((o) => o !== x).map((o) => pieceOf(o, tz)) });
    if (!u.deleted_at) for (const x of shifts) { // anonymised: what was planned says nothing any more
      const key = keyOf(u, department(x, u.department_id));
      const minutes = shiftNetMinutes({ start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes });
      if ((absencesOf.get(u.id) ?? []).some((a) => a.date_from <= x.date && a.date_to >= x.date)) {
        add(away, key, x.date, minutes);
        continue;
      }
      add(plan, key, x.date, minutes);
      add(extra.plan, key, x.date, surcharge(u, withOthers(x)));
      if (x.date >= today) continue;
      if (shiftTimes(x, tz).endAt > now) running.add(dayKey(u.id, x.date));
      else if (!isBooked(x, shifts, booked, tz)) add(unbooked, key, x.date, minutes);
    }
    for (const [date, minutes] of workedByDay(own, rules)) {
      const planned = shifts.filter((x) => x.date === date);
      // where the plan counts, what is booked already stays with it, so that nothing counts twice
      const byPlan = (date >= today || running.has(dayKey(u.id, date))) && planned.length > 0 && !u.deleted_at;
      const shares = new Map<string, number>();
      const share = (id: string | null, n: number) => shares.set(keyOf(u, id), (shares.get(keyOf(u, id)) ?? 0) + n);
      const more = (id: string | null, n: number) => add(extra.worked, keyOf(u, id), date, n);
      if (byPlan)
        for (const x of planned) {
          const id = department(x, u.department_id);
          share(id, shiftNetMinutes({ start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes }));
          more(id, surcharge(u, withOthers(x)));
        }
      else
        for (const e of booked.filter((x) => x.date === date)) {
          // the shift of the night before, too: what was booked after midnight belongs to it
          const around = shifts.filter((x) => x.date === date || x.date === addDays(date, -1));
          const shift = around.find((x) => e.startAt && e.endAt && ((t) => t.startAt < e.endAt! && t.endAt > e.startAt!)(shiftTimes(x, tz))) ?? planned[0];
          const id = department({ location: e.location }, shift ? department(shift, u.department_id) : u.department_id);
          share(id, netOf(e));
          more(id, surcharge(u, { ...e, others: booked.filter((x) => x !== e) }));
        }
      const all = [...shares.values()].reduce((a, n) => a + n, 0);
      if (!all) add(worked, keyOf(u, department({ location: 'office' }, u.department_id)), date, minutes);
      let left = minutes;
      for (const [i, [key, n]] of [...shares].entries()) {
        const part = i === shares.size - 1 ? left : Math.round((minutes * n) / all);
        left -= part;
        if (all) add(worked, key, date, part);
      }
    }
  }
  const keys = new Map(users.map((u) => [u.id, new Set<string>()]));
  for (const map of [plan, worked, unbooked, away]) for (const key of map.keys()) keys.get(key.split('|')[0])!.add(key);
  const open = new Set(Array.from(running).flatMap((k) => ((id, date) => Array.from(keys.get(id) ?? [], (key) => dayKey(key, date)))(k.split(' ')[0], k.split(' ')[1])));
  const people = users.flatMap((u) => Array.from(keys.get(u.id)!, (key) => ({ id: u.id, key, name: u.name, departmentId: key.split('|')[1] || null, rate: hourlyRate(u), gone: !!u.deleted_at })));
  return costReport({ people, departments, plan, worked, extra, unbooked, away, running: open, days: Array.from(eachDay(from, to)), today, weeklyBudget: companyBudget(org) });
}
