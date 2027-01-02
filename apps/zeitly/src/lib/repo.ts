import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { breaksFit } from '@/domain/breaks';
import type { Absence, AbsenceType, Break, EntryLocation, EntrySource, EntryType, ISODate, TimeEntry } from '@/domain/types';
import { contractOn } from '@/domain/contract';
import { employedWithin } from '@/domain/stays';
import { toISODate } from '@/domain/time';
import { perPerson } from './batch';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';

// ---------- rows ----------
export interface EntryRow {
  id: string;
  org_id: string;
  user_id: string;
  date: string;
  start_at: string | null;
  end_at: string | null;
  break_minutes: number;
  breaks: Break[] | null;
  duration_minutes: number | null;
  type: EntryType;
  location: EntryLocation;
  project_id: string | null;
  note: string | null;
  source: EntrySource;
  status: TimeEntry['status'];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}
export interface AbsenceRow {
  id: string;
  org_id: string;
  user_id: string;
  date_from: string;
  date_to: string;
  type: AbsenceType;
  half_day: boolean;
  /** So many minutes of the one day; half_day is set as well. */
  minutes?: number | null;
  note: string | null;
  /** Shifts of these days that somebody else took over: the hours the person would have worked. */
  covered?: Array<{ shift: string; date: string; minutes: number }> | null;
  /** Entered together with those of other people, see company-holiday.ts. */
  batch?: string | null;
  /** One of the same day off every week, see createSeries. */
  series?: string | null;
  /** Hours lost to the weather: the site. */
  project_id?: string | null;
  status: Absence['status'];
  decided_by: string | null;
  decided_at: string | null;
  /** Why a request was turned down. */
  decision_note?: string | null;
  created_by: string | null;
  created_at: string;
}
export interface ProjectRow {
  id: string;
  org_id: string;
  code: string;
  name: string;
  customer: string | null;
  cost_center: string | null;
  color: string | null;
  billable: boolean;
  active: boolean;
}
export interface TimerRow {
  user_id: string;
  org_id: string;
  started_at: string;
  type: EntryType;
  location: EntryLocation;
  project_id: string | null;
  note: string | null;
  break_started_at: string | null;
  break_minutes: number;
  breaks: Break[];
}
export interface PeriodRow {
  id: string;
  org_id: string;
  user_id: string;
  year: number;
  month: number;
  status: 'open' | 'submitted' | 'approved' | 'exported' | 'reopened';
  submitted_at: string | null;
  submitted_ip: string | null;
  /** The employee = confirmation of the records; anyone else = submitted on their behalf. */
  submitted_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  exported_at: string | null;
  balance_start: number;
  balance_end: number;
  summary: Record<string, unknown>;
  employee_note: string | null;
  /** The employee's confirmation of an approved month and the approval it belongs to: read it with countersignedAt. */
  countersigned_at: string | null;
  countersigned_ip: string | null;
  countersigned_approval: string | null;
}

/** Times of breaks that do not match the booking (changed by a version that did not know them yet) count as not known. */
export const withKnownBreaks = <T extends Pick<EntryRow, 'breaks' | 'break_minutes' | 'start_at' | 'end_at'>>(r: T): T => (r.breaks?.length && !breaksFit(r.breaks, r.start_at, r.end_at, r.break_minutes) ? { ...r, breaks: null } : r);

export function toEntry(r: EntryRow): TimeEntry {
  return {
    id: r.id,
    userId: r.user_id,
    date: r.date,
    startAt: r.start_at,
    endAt: r.end_at,
    breakMinutes: r.break_minutes,
    ...(r.breaks?.length ? { breaks: r.breaks } : {}),
    durationMinutes: r.duration_minutes,
    type: r.type,
    location: r.location,
    projectId: r.project_id,
    note: r.note,
    source: r.source,
    status: r.status,
  };
}
export function toAbsence(r: AbsenceRow): Absence {
  return { id: r.id, userId: r.user_id, dateFrom: r.date_from, dateTo: r.date_to, type: r.type, portion: r.half_day ? 0.5 : 1, minutes: r.minutes ?? null, note: r.note, status: r.status };
}

// ---------- users ----------
export async function listUsers(db: DbClient, orgId: string, opts: { includeInactive?: boolean } = {}): Promise<UserRow[]> {
  const { rows } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and deleted_at is null ${opts.includeInactive ? '' : 'and active'} order by name`, [orgId]);
  return rows.sort(byName);
}
export async function getUser(db: DbClient, orgId: string, id: string): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = $2 and deleted_at is null`, [orgId, id]);
  return rows[0] ?? null;
}
/** Deputies ($1 company, $3 this moment) whose days include today. Whoever they stand in for has to lead a team themselves still. */
export const DEPUTIES_TODAY = `zt_deputies d join zt_orgs o on o.id = d.org_id and d.org_id = $1 and ($3::timestamptz at time zone o.time_zone)::date between d.date_from and d.date_to
  join zt_users away on away.id = d.user_id and away.active and away.deleted_at is null and away.role in ('manager','admin','owner')`;
/** Users visible to a manager: direct reports, those of somebody they stand in for today (see deputies.ts), and everyone for admins. */
export async function visibleUsers(db: DbClient, viewer: UserRow, opts: { includeInactive?: boolean } = {}): Promise<UserRow[]> {
  if (viewer.role === 'owner' || viewer.role === 'admin' || viewer.role === 'payroll') return listUsers(db, viewer.org_id, opts);
  if (viewer.role === 'manager') {
    const { rows } = await db.query<UserRow>(
      `select * from zt_users where org_id = $1 and deleted_at is null ${opts.includeInactive ? '' : 'and active'} and (manager_id = $2 or id = $2
         or exists (select 1 from ${DEPUTIES_TODAY} where d.deputy_id = $2 and d.user_id = zt_users.manager_id and d.user_id <> zt_users.id)) order by name`,
      [viewer.org_id, viewer.id, new Date().toISOString()],
    );
    return rows.sort(byName);
  }
  return [viewer];
}
/**
 * Visible users who belong to the days from..to: everyone active, and people who left as long as the days hold
 * something of them (month closed, booking, absence) or lie before the end of their employment. People without time
 * recording only appear when they booked something or a month was handed in.
 */
export async function visibleUsersBetween(db: DbClient, viewer: UserRow, from: ISODate, to: ISODate): Promise<UserRow[]> {
  return presentBetween(db, viewer.org_id, await visibleUsers(db, viewer, { includeInactive: true }), from, to);
}
export async function presentBetween(db: DbClient, orgId: string, users: UserRow[], from: ISODate, to: ISODate): Promise<UserRow[]> {
  if (users.every((u) => u.active && recordsTime(u) && u.role !== 'payroll')) return users;
  const { rows } = await db.query<{ user_id: string; recorded: boolean; there: boolean }>(
    `select user_id, bool_or(recorded) as recorded, bool_or(there) as there from (
       select user_id, status <> 'open' as recorded, status <> 'open' as there from zt_periods where org_id = $1 and (year * 100 + month) between $4 and $5
       union all select user_id, true, true from zt_time_entries where org_id = $1 and deleted_at is null and date between $2 and $3
       union all select user_id, false, true from zt_absences where org_id = $1 and deleted_at is null and status = 'approved' and date_from <= $3 and date_to >= $2
     ) x group by user_id`,
    [orgId, from, to, yearMonth(from), yearMonth(to)],
  );
  const recorded = new Map(rows.map((r) => [r.user_id, r.recorded]));
  const there = new Set(rows.filter((r) => r.there).map((r) => r.user_id));
  // who does payroll records no time, but may have done so in another role
  return users.filter((u) => (u.role === 'payroll' ? there.has(u.id) : recorded.get(u.id) || (recordsTime(u) && (u.active || recorded.has(u.id) || (!!u.employment?.endDate && employedWithin(u.employment, from, to))))));
}
export const recordsTime = (u: Pick<UserRow, 'employment'>) => u.employment?.recordsTime !== false;
/** Clocking needs a start and an end; whoever records only the hours of a day, or nothing, has no use for a PIN. */
export function usesClock(user: UserRow, org: OrgRow): boolean {
  const emp = contractOn(userEmployment(user, orgRules(org)), toISODate(new Date(), org.time_zone));
  return user.active && user.role !== 'payroll' && recordsTime(user) && emp.recordMode === 'full';
}
const yearMonth = (d: ISODate) => Number(d.slice(0, 4)) * 100 + Number(d.slice(5, 7));

// ---------- projects ----------
const projectsOf = perPerson((db, orgIds: string[], onlyActive: boolean) => db.query<ProjectRow>(`select id, org_id, code, name, customer, cost_center, color, billable, active from zt_projects where org_id = any($1::uuid[]) ${onlyActive ? 'and active' : ''} order by code`, [orgIds]).then((r) => r.rows), (p) => p.org_id);
export function listProjects(db: DbClient, orgId: string, onlyActive = true): Promise<ProjectRow[]> {
  return projectsOf(db, orgId, onlyActive);
}
/** Names by id, also of projects that are closed by now; nothing is read when no id is given. */
export async function projectNames(db: DbClient, orgId: string, ids: Array<string | null>): Promise<Map<string, string>> {
  return new Map(ids.some(Boolean) ? (await listProjects(db, orgId, false)).map((p) => [p.id, p.name]) : []);
}

// ---------- entries ----------
const entriesOf = perPerson((db, ids: string[], orgId: string, from: string, to: string) => listEntriesOf(db, orgId, ids, from, to), (e) => e.user_id);
export function listEntries(db: DbClient, orgId: string, userId: string, from: ISODate, to: ISODate): Promise<EntryRow[]> {
  return entriesOf(db, userId, orgId, from, to);
}
export async function listOrgEntries(db: DbClient, orgId: string, from: ISODate, to: ISODate): Promise<EntryRow[]> {
  const { rows } = await db.query<EntryRow>(`select * from zt_time_entries where org_id = $1 and deleted_at is null and date between $2 and $3 order by user_id, date, start_at nulls last`, [orgId, from, to]);
  return rows.map(withKnownBreaks);
}
/** Everything that was ever worked on some projects; standby is no work on one. */
export async function listProjectEntries(db: DbClient, orgId: string, projectIds: string[]): Promise<EntryRow[]> {
  const { rows } = await db.query<EntryRow>(`select * from zt_time_entries where org_id = $1 and project_id = any($2::uuid[]) and deleted_at is null and type <> 'oncall' order by date`, [orgId, projectIds]);
  return rows.map(withKnownBreaks);
}
export async function listEntriesOf(db: DbClient, orgId: string, userIds: string[], from: ISODate, to: ISODate): Promise<EntryRow[]> {
  const { rows } = await db.query<EntryRow>(`select * from zt_time_entries where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and date between $3 and $4 order by date, start_at nulls last, created_at`, [orgId, userIds, from, to]);
  return rows.map(withKnownBreaks);
}
/** Bookings of a day that are still going on at a later moment. */
export async function listEntriesOver(db: DbClient, orgId: string, userIds: string[], date: ISODate, moment: string): Promise<EntryRow[]> {
  const { rows } = await db.query<EntryRow>(`select * from zt_time_entries where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and date = $3 and end_at > $4 order by start_at`, [orgId, userIds, date, moment]);
  return rows.map(withKnownBreaks);
}
export async function getEntry(db: DbClient, orgId: string, id: string): Promise<EntryRow | null> {
  const { rows } = await db.query<EntryRow>(`select * from zt_time_entries where org_id = $1 and id = $2 and deleted_at is null`, [orgId, id]);
  return rows[0] ? withKnownBreaks(rows[0]) : null;
}
export interface EntryInput {
  date: ISODate;
  startAt: string | null;
  endAt: string | null;
  breakMinutes: number;
  /** Has to add up to breakMinutes. */
  breaks?: Break[] | null;
  durationMinutes: number | null;
  type: EntryType;
  location: EntryLocation;
  projectId: string | null;
  note: string | null;
  source: EntrySource;
}
const breaksJson = (b: Break[] | null | undefined) => (b?.length ? JSON.stringify(b) : null);
export async function insertEntry(db: DbClient, orgId: string, userId: string, actorId: string | null, e: EntryInput): Promise<EntryRow> {
  const { rows } = await db.query<EntryRow>(
    `insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, duration_minutes, type, location, project_id, note, source, created_by, breaks)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`,
    [orgId, userId, e.date, e.startAt, e.endAt, e.breakMinutes, e.durationMinutes, e.type, e.location, e.projectId, e.note, e.source, actorId, breaksJson(e.breaks)],
  );
  return rows[0];
}
export async function updateEntry(db: DbClient, orgId: string, id: string, e: Partial<EntryInput>): Promise<EntryRow> {
  const sets: string[] = [];
  const params: unknown[] = [orgId, id];
  const map: Record<string, string> = { date: 'date', startAt: 'start_at', endAt: 'end_at', breakMinutes: 'break_minutes', durationMinutes: 'duration_minutes', type: 'type', location: 'location', projectId: 'project_id', note: 'note', source: 'source' };
  for (const [k, col] of Object.entries(map)) {
    if (k in e) {
      params.push((e as Record<string, unknown>)[k]);
      sets.push(`${col} = $${params.length}`);
    }
  }
  if ('breaks' in e) {
    params.push(breaksJson(e.breaks));
    sets.push(`breaks = $${params.length}`);
  }
  sets.push(`updated_at = now()`);
  const { rows } = await db.query<EntryRow>(`update zt_time_entries set ${sets.join(', ')} where org_id = $1 and id = $2 returning *`, params);
  return rows[0];
}
export async function softDeleteEntry(db: DbClient, orgId: string, id: string): Promise<void> {
  await db.query(`update zt_time_entries set deleted_at = now(), updated_at = now() where org_id = $1 and id = $2`, [orgId, id]);
}

// ---------- absences ----------
const absencesOf = perPerson(
  (db, ids: string[], orgId: string, from: string, to: string) => db.query<AbsenceRow>(`select * from zt_absences where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and date_from <= $4 and date_to >= $3 order by date_from`, [orgId, ids, from, to]).then((r) => r.rows),
  (a) => a.user_id,
);
export function listAbsences(db: DbClient, orgId: string, userId: string, from: ISODate, to: ISODate): Promise<AbsenceRow[]> {
  return absencesOf(db, userId, orgId, from, to);
}
export async function listOrgAbsences(db: DbClient, orgId: string, from: ISODate, to: ISODate, status?: AbsenceRow['status']): Promise<AbsenceRow[]> {
  const params: unknown[] = [orgId, from, to];
  let sql = `select * from zt_absences where org_id = $1 and deleted_at is null and date_from <= $3 and date_to >= $2`;
  if (status) {
    params.push(status);
    sql += ` and status = $4`;
  }
  const { rows } = await db.query<AbsenceRow>(sql + ` order by date_from`, params);
  return rows;
}
export async function insertAbsence(db: DbClient, orgId: string, userId: string, actorId: string, a: { dateFrom: ISODate; dateTo: ISODate; type: AbsenceType; halfDay: boolean; minutes?: number | null; note: string | null; projectId?: string | null; status: AbsenceRow['status']; batch?: string; series?: string }): Promise<AbsenceRow> {
  const { rows } = await db.query<AbsenceRow>(
    `insert into zt_absences (org_id, user_id, date_from, date_to, type, half_day, note, status, created_by, batch, minutes, series, project_id, decided_by, decided_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9::uuid,$10,$11,$12,$13, case when $8::text = 'approved' then $9::uuid else null end, case when $8::text = 'approved' then now() else null end) returning *`,
    [orgId, userId, a.dateFrom, a.dateTo, a.type, a.halfDay || !!a.minutes, a.note, a.status, actorId, a.batch ?? null, a.minutes ?? null, a.series ?? null, a.projectId ?? null],
  );
  return rows[0];
}
export async function decideAbsence(db: DbClient, orgId: string, id: string, actorId: string, status: 'approved' | 'rejected', reason: string | null = null): Promise<AbsenceRow | null> {
  const { rows } = await db.query<AbsenceRow>(`update zt_absences set status = $3, decided_by = $4, decided_at = now(), decision_note = $5, updated_at = now() where org_id = $1 and id = $2 and deleted_at is null returning *`, [orgId, id, status, actorId, reason]);
  return rows[0] ?? null;
}
export async function softDeleteAbsence(db: DbClient, orgId: string, id: string): Promise<void> {
  await db.query(`update zt_absences set deleted_at = now(), updated_at = now() where org_id = $1 and id = $2`, [orgId, id]);
}

// ---------- timers ----------
export async function getTimer(db: DbClient, userId: string): Promise<TimerRow | null> {
  const { rows } = await db.query<TimerRow>(`select * from zt_timers where user_id = $1`, [userId]);
  return rows[0] ?? null;
}

// ---------- periods ----------
const PERIOD_FIELDS = ['id', 'org_id', 'user_id', 'year', 'month', 'status', 'submitted_at', 'submitted_ip', 'submitted_by', 'approved_by', 'approved_at', 'exported_at', 'balance_start', 'balance_end', 'summary', 'employee_note', 'countersigned_at', 'countersigned_ip', 'countersigned_approval'];
/** Columns of PeriodRow. The snapshot is large and stays on the server; read it with getSnapshot (lib/snapshot). */
export const PERIOD_COLS = PERIOD_FIELDS.join(', ');
export const periodCols = (alias: string) => PERIOD_FIELDS.map((f) => `${alias}.${f}`).join(', ');

const periodOf = perPerson((db, ids: string[], orgId: string, year: number, month: number) => db.query<PeriodRow>(`select ${PERIOD_COLS} from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and year = $3 and month = $4`, [orgId, ids, year, month]).then((r) => r.rows), (p) => p.user_id);
export async function getPeriod(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<PeriodRow | null> {
  return (await periodOf(db, userId, orgId, year, month))[0] ?? null;
}
/** Period rows of all months touched by the days from..to. */
export async function listPeriodsBetween(db: DbClient, orgId: string, userId: string, from: ISODate, to: ISODate): Promise<PeriodRow[]> {
  const { rows } = await db.query<PeriodRow>(`select ${PERIOD_COLS} from zt_periods where org_id = $1 and user_id = $2 and (year * 100 + month) between $3 and $4 order by year, month`, [orgId, userId, yearMonth(from), yearMonth(to)]);
  return rows;
}
export function isLockedStatus(status: PeriodRow['status'] | undefined | null): boolean {
  return status === 'submitted' || status === 'approved' || status === 'exported';
}
/** Approved and exported months are shown and exported as approved, never recalculated. */
export function isFrozenStatus(status: PeriodRow['status'] | undefined | null): boolean {
  return status === 'approved' || status === 'exported';
}
