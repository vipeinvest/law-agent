import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { clockTime } from '@/domain/fields';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { lacking } from '@/domain/qualifications';
import { staffingGaps, type StaffingGap, type StaffingRule } from '@/domain/staffing';
import { addDays, toISODate, weekStart } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { assertDepartment, listDepartments, worksFor } from './departments';
import { inTx } from './locks';
import { orgRules, type OrgRow } from './org';
import { heldBy, listQualifications } from './qualifications';
import type { ShiftRow } from './repo-v2';
import { assertProject, plannedPeople } from './team';

/** How many people a place takes at least, and where the roster has fewer; see also domain/staffing.ts. */

const MAX_RULES = 100;
export const staffingSchema = z
  .object({
    id: z.string().uuid().optional(),
    departmentId: z.string().uuid().nullable().default(null),
    projectId: z.string().uuid().nullable().default(null),
    days: z.array(z.number().int().min(1).max(7)).min(1, 'Bitte mindestens einen Tag wählen.').max(7).transform((days) => [...new Set(days)].sort()),
    holidays: z.boolean().default(false),
    start: clockTime,
    end: clockTime,
    people: z.number().int().min(1).max(50),
    qualificationId: z.string().uuid().nullable().default(null),
  })
  .refine((r) => !(r.departmentId && r.projectId), { message: 'Bitte entweder eine Abteilung oder ein Projekt wählen.', path: ['projectId'] });

type Stored = StaffingRule & { createdBy?: string };
const storedIn = (settings: OrgRow['settings']): Stored[] => (settings as { staffing?: Stored[] } | null)?.staffing ?? [];

/** Admins see all of them, managers those for everybody, their departments, projects their people are planned on, and their own. */
async function seenBy(db: DbClient, s: Session, shifts: ShiftRow[]): Promise<(r: Stored) => boolean> {
  if (!hasRole(s.user, 'manager')) return () => false;
  if (hasRole(s.user, 'admin')) return () => true;
  const people = await plannedPeople(db, s);
  const departments = new Set(people.map((u) => u.department_id));
  const ids = new Set(people.map((u) => u.id));
  const projects = new Set(shifts.filter((x) => ids.has(x.user_id)).map((x) => x.project_id));
  return (r) => r.createdBy === s.user.id || (r.departmentId ? departments.has(r.departmentId) : !r.projectId || projects.has(r.projectId));
}
/** All of the company with and without a person, as the hours count whoever plans them. */
const planned = async (db: DbClient, orgId: string, from: ISODate, to: ISODate) =>
  (await db.query<ShiftRow & { department_id: string | null; home: string | null }>(
    `select x.id, x.org_id, coalesce(x.user_id::text, '') as user_id, x.date, x.start_time, x.end_time, x.location, x.project_id, x.department_id, x.needs, u.department_id as home
      from zt_shifts x left join zt_users u on u.id = x.user_id where x.org_id = $1 and x.deleted_at is null and not x.removed and u.deleted_at is null and x.date between $2 and $3`,
    [orgId, from, to],
  )).rows;
const WEEKS_BACK = 14;

/** The rules this session sees and the hours of the week in which somebody is missing. Shifts nobody has or comes to are named elsewhere, so they count here. */
export async function staffingWeek(db: DbClient, s: Session, monday: ISODate): Promise<{ rules: StaffingRule[]; gaps: StaffingGap[] }> {
  const stored = storedIn(s.org.settings);
  if (!stored.length) return { rules: [], gaps: [] };
  const [shifts, departments, projects] = await Promise.all([planned(db, s.org.id, addDays(monday, -WEEKS_BACK), addDays(monday, 7)), listDepartments(db, s.org.id), db.query<{ id: string }>(`select id from zt_projects where org_id = $1 and active`, [s.org.id])]);
  const counts = worksFor(s.org, departments);
  const sees = await seenBy(db, s, shifts);
  // what is done with a project that is closed needs nobody
  const rules = stored.filter((r) => sees(r) && (!r.projectId || projects.rows.some((p) => p.id === r.projectId)));
  const free = holidayMap(yearsInRange(monday, addDays(monday, 6)), orgRules(s.org).extraHolidays);
  const holidays = new Set([...free].filter(([, h]) => h.factor >= 1).map(([d]) => d));
  const qualifications = rules.some((r) => r.qualificationId) ? await listQualifications(db, s.org.id) : [];
  const held = qualifications.length ? await heldBy(db, s.org.id, [...new Set(shifts.filter((x) => x.user_id && x.date >= addDays(monday, -1)).map((x) => x.user_id))]) : {};
  // one that has been deleted since is not asked for any more
  const named = rules.map(({ createdBy: _, ...r }) => {
    const q = qualifications.find((x) => x.id === r.qualificationId);
    return { ...r, qualificationId: q?.id ?? null, qualification: q?.name ?? null };
  });
  const has = (x: ShiftRow, id: string) => (x.user_id ? !lacking(qualifications, held, x.user_id, [id], x.date).length : x.needs.includes(id));
  const gapsOf = (r: StaffingRule, more: StaffingGap[]) =>
    staffingGaps(
      r,
      monday,
      [
        ...shifts.filter((x) => (r.projectId ? x.project_id === r.projectId : !r.departmentId || counts(x, x.home) === r.departmentId) && (!r.qualificationId || has(x, r.qualificationId))).map((x) => ({ date: x.date, start: x.start_time, end: x.end_time })),
        ...more.flatMap((g) => Array.from({ length: g.missing }, () => g)),
      ],
      holidays,
    );
  // whoever is missing with a qualification is one of those who are missing altogether, and named once
  const special = named.filter((r) => r.qualificationId).map((r) => ({ r, gaps: gapsOf(r, []) }));
  const within = (a: StaffingRule, b: StaffingRule) => (!b.departmentId && !b.projectId) || (a.departmentId === b.departmentId && a.projectId === b.projectId);
  const gaps = named.flatMap((r) => special.find((x) => x.r === r)?.gaps ?? gapsOf(r, special.filter((x) => within(x.r, r)).flatMap((x) => x.gaps)));
  return { rules: named, gaps };
}

/** The days to come on which somebody is missing, by place, those with the next one first. */
export async function staffingAhead(db: DbClient, s: Session, days = 14): Promise<Array<{ place: string; dates: ISODate[] }>> {
  if (!storedIn(s.org.settings).length) return [];
  const from = toISODate(new Date(), s.org.time_zone);
  const to = addDays(from, days - 1);
  const out = new Map<string, Set<ISODate>>();
  const names = new Map((await db.query<{ id: string; name: string }>(`select id, name from zt_projects where org_id = $1 union all select id, name from zt_departments where org_id = $1`, [s.org.id])).rows.map((x) => [x.id, x.name]));
  for (let monday = weekStart(from); monday <= to; monday = addDays(monday, 7)) {
    const { rules, gaps } = await staffingWeek(db, s, monday);
    for (const g of gaps.filter((x) => x.date >= from && x.date <= to)) {
      const rule = rules.find((r) => r.id === g.ruleId)!;
      const place = names.get(rule.projectId ?? rule.departmentId ?? '') ?? 'Ganze Firma';
      out.set(place, (out.get(place) ?? new Set()).add(g.date));
    }
  }
  return [...out].map(([place, dates]) => ({ place, dates: [...dates].sort() })).sort((a, b) => a.dates[0].localeCompare(b.dates[0]) || a.place.localeCompare(b.place, 'de'));
}

/** Changes the list under a lock, so that two at the same time lose nothing. */
async function change(db: Db, s: Session, fn: (list: Stored[], c: DbClient) => Promise<Stored[]>): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query<Pick<OrgRow, 'settings'>>(`select settings from zt_orgs where id = $1 for no key update`, [s.org.id]);
    const next = await fn(storedIn(rows[0].settings), c);
    await c.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('staffing', $2::jsonb), updated_at = now() where id = $1`, [s.org.id, JSON.stringify(next)]);
  });
}
const today = () => new Date().toISOString().slice(0, 10);
/** What the page of this manager shows; the range is that of the week they look at, give or take. */
async function ownRule(c: DbClient, s: Session, list: Stored[], id: string): Promise<Stored> {
  const rule = list.find((r) => r.id === id);
  if (!rule || !(await seenBy(c, s, await planned(c, s.org.id, addDays(today(), -60), addDays(today(), 400))))(rule)) throw new ApiError(404, 'Diese Angabe gibt es nicht mehr.');
  return rule;
}

export async function saveStaffing(db: Db, s: Session, actor: AuditActor, b: z.output<typeof staffingSchema>): Promise<StaffingRule> {
  await assertDepartment(db, s.org.id, b.departmentId);
  await assertProject(db, s.org.id, b.projectId);
  if (b.qualificationId && !(await listQualifications(db, s.org.id)).some((q) => q.id === b.qualificationId)) throw new ApiError(400, 'Diese Qualifikation gibt es nicht mehr. Bitte die Seite neu laden.');
  const rule: Stored = { ...b, id: b.id ?? randomUUID(), createdBy: s.user.id };
  await change(db, s, async (list, c) => {
    const before = b.id ? await ownRule(c, s, list, b.id) : null;
    if (before) rule.createdBy = before.createdBy;
    if (b.departmentId && b.departmentId !== before?.departmentId && !hasRole(s.user, 'admin') && !(await plannedPeople(c, s)).some((u) => u.department_id === b.departmentId)) throw new ApiError(403, 'In dieser Abteilung planst du niemanden.');
    if (!before && list.length >= MAX_RULES) throw new ApiError(400, `Mehr als ${MAX_RULES} Angaben sind nicht möglich.`);
    await audit(c, actor, s.org.id, before ? 'staffing.update' : 'staffing.create', 'staffing', rule.id, before, rule);
    return before ? list.map((r) => (r.id === rule.id ? rule : r)) : [...list, rule];
  });
  return rule;
}
export async function removeStaffing(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  await change(db, s, async (list, c) => {
    const before = await ownRule(c, s, list, id);
    await audit(c, actor, s.org.id, 'staffing.delete', 'staffing', id, before, null);
    return list.filter((r) => r.id !== id);
  });
}
