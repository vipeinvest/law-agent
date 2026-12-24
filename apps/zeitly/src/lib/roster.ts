import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { getTimer, insertEntry, isLockedStatus, listAbsences, listEntries, listOrgAbsences, listPeriodsBetween, listUsers, recordsTime, type AbsenceRow, type EntryRow } from './repo';
import { listShifts, type ShiftRow } from './repo-v2';
import { assertRangeEditable, editRanges, inTx, lockedError, lockedMonths, lockUsers, withUserLock } from './locks';
import { assertCanManage, assertProject, plannedPeople } from './team';
import { evaluatePeriod } from '@/domain/rules';
import type { EntryLocation, TimeEntry, Violation } from '@/domain/types';
import { addDays, isoWeekKey, localDateTimeToInstant, minutesBetween, toISODate, weekStart } from '@/domain/time';
import { escapeHtml, layout, sendMail } from './mail';
import { env } from './env';
import { ABSENCE_LABELS, fmtDate, LOCATION_LABELS, WEEKDAYS_SHORT } from './format';

export const shiftSchema = z.object({
  id: z.string().uuid().optional(),
  userId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
  breakMinutes: z.number().int().min(0).max(600).default(30),
  location: z.enum(['office', 'remote', 'field']).default('office'),
  projectId: z.string().uuid().nullable().optional(),
  note: z.string().max(300).nullable().optional(),
});
export type ShiftInput = z.infer<typeof shiftSchema>;

export function shiftNetMinutes(s: Pick<ShiftRow, 'start_time' | 'end_time' | 'break_minutes'>): number {
  const [sh, sm] = s.start_time.split(':').map(Number);
  const [eh, em] = s.end_time.split(':').map(Number);
  let gross = eh * 60 + em - (sh * 60 + sm);
  if (gross <= 0) gross += 24 * 60; // over midnight
  return Math.max(0, gross - s.break_minutes);
}

/** Planned minutes per date for one employee (published shifts only). */
export async function plannedMinutes(db: DbClient, orgId: string, userId: string, from: string, to: string): Promise<Record<string, number>> {
  const shifts = await listShifts(db, orgId, from, to, userId);
  const out: Record<string, number> = {};
  for (const s of shifts) if (s.status === 'published') out[s.date] = (out[s.date] ?? 0) + shiftNetMinutes(s);
  return out;
}

export async function upsertShift(db: DbClient, s: Session, actor: AuditActor, input: ShiftInput): Promise<ShiftRow> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  await assertCanManage(db, s, input.userId);
  if (input.start === input.end) throw new ApiError(400, 'Beginn und Ende sind gleich.');
  const net = shiftNetMinutes({ start_time: input.start, end_time: input.end, break_minutes: input.breakMinutes });
  if (net > 720) throw new ApiError(400, 'Eine Schicht darf netto nicht länger als 12 Stunden sein (AZG § 9).');
  await assertProject(db, s.org.id, input.projectId);
  const target = { userId: input.userId, from: input.date, to: input.date };
  if (input.id) {
    const found = await getShift(db, s.org.id, input.id);
    if (!found) throw new ApiError(404, 'Schicht nicht gefunden.');
    await assertCanManage(db, s, found.user_id);
    return inTx(db, async (c) => {
      await lockUsers(c, [found.user_id, input.userId]);
      const before = await currentShift(c, s.org.id, found);
      if (!before) throw new ApiError(404, 'Schicht nicht gefunden.');
      await assertRangeEditable(c, s, before.user_id, before.date, before.date);
      await assertRangeEditable(c, s, target.userId, target.from, target.to);
      const { rows } = await c.query<ShiftRow>(`update zt_shifts set user_id = $3, date = $4, start_time = $5, end_time = $6, break_minutes = $7, location = $8, project_id = $9, note = $10, status = 'draft', updated_at = now() where org_id = $1 and id = $2 returning *`, [s.org.id, input.id, input.userId, input.date, input.start, input.end, input.breakMinutes, input.location, input.projectId ?? null, input.note ?? null]);
      await audit(c, actor, s.org.id, 'shift.update', 'shift', before.id, before, rows[0]);
      return rows[0];
    });
  }
  return editRanges(db, s, [target], async (c) => {
    const { rows } = await c.query<ShiftRow>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`, [s.org.id, input.userId, input.date, input.start, input.end, input.breakMinutes, input.location, input.projectId ?? null, input.note ?? null, s.user.id]);
    await audit(c, actor, s.org.id, 'shift.create', 'shift', rows[0].id, null, rows[0]);
    return rows[0];
  });
}

async function getShift(db: DbClient, orgId: string, id: string): Promise<ShiftRow | null> {
  const { rows } = await db.query<ShiftRow>(`select * from zt_shifts where org_id = $1 and id = $2 and deleted_at is null`, [orgId, id]);
  return rows[0] ?? null;
}

/** The shift as it is now that its person is locked; refused when it went to somebody else in the meantime. */
async function currentShift(c: DbClient, orgId: string, found: ShiftRow): Promise<ShiftRow | null> {
  const now = await getShift(c, orgId, found.id);
  if (now && now.user_id !== found.user_id) throw new ApiError(409, 'Die Schicht wurde gerade geändert. Bitte neu laden.');
  return now;
}

export async function deleteShift(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<void> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const found = await getShift(db, s.org.id, id);
  if (!found) return;
  await assertCanManage(db, s, found.user_id);
  await withUserLock(db, found.user_id, async (c) => {
    const before = await currentShift(c, s.org.id, found);
    if (!before) return;
    await assertRangeEditable(c, s, before.user_id, before.date, before.date);
    const { rows } = await c.query<ShiftRow>(`update zt_shifts set deleted_at = now(), updated_at = now() where org_id = $1 and id = $2 and deleted_at is null returning *`, [s.org.id, id]);
    if (rows[0]) await audit(c, actor, s.org.id, 'shift.delete', 'shift', id, rows[0], null);
  });
}

/**
 * Whole-week actions touch many people: shifts in closed months are left out and counted, the rest goes ahead.
 * When nothing else is left the action is refused like any other change to a closed month.
 */
async function splitByLock<T extends { user_id: string; date: string }>(c: DbClient, s: Session, items: T[]): Promise<{ open: T[]; locked: number }> {
  await lockUsers(c, items.map((x) => x.user_id));
  const open: T[] = [];
  const closed = new Map<string, Awaited<ReturnType<typeof lockedMonths>>>();
  let locked = 0;
  for (const x of items) {
    const key = `${x.user_id}:${x.date.slice(0, 7)}`;
    if (!closed.has(key)) closed.set(key, await lockedMonths(c, s, x.user_id, x.date, x.date));
    if (closed.get(key)?.length) locked++;
    else open.push(x);
  }
  if (locked && !open.length) {
    const rows = Array.from(closed.values()).flat();
    throw lockedError(s, rows.filter((r, i) => rows.findIndex((o) => o.year === r.year && o.month === r.month) === i));
  }
  return { open, locked };
}

/** Copy all shifts of the source week to the target week (drafts). */
export async function copyWeek(db: DbClient, s: Session, actor: AuditActor, fromMonday: string, toMonday: string, userIds?: string[]): Promise<{ copied: number; locked: number }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const offset = Math.round((new Date(toMonday).getTime() - new Date(fromMonday).getTime()) / 86400000);
  return inTx(db, async (c) => {
    const team = await plannedPeople(c, s);
    const source = async () => ofPeople(await listShifts(c, s.org.id, fromMonday, addDays(fromMonday, 6)), team);
    await lockUsers(c, (await source()).map((sh) => sh.user_id));
    const src = await source();
    const existing = await listShifts(c, s.org.id, toMonday, addDays(toMonday, 6));
    const wanted = src
      .filter((sh) => !userIds || userIds.includes(sh.user_id))
      .map((sh) => ({ ...sh, date: addDays(sh.date, offset) }))
      .filter((sh) => !existing.some((e) => e.user_id === sh.user_id && e.date === sh.date && e.start_time === sh.start_time));
    const { open, locked } = await splitByLock(c, s, wanted);
    for (const sh of open) {
      await c.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [s.org.id, sh.user_id, sh.date, sh.start_time, sh.end_time, sh.break_minutes, sh.location, sh.project_id, sh.note, s.user.id]);
    }
    await audit(c, actor, s.org.id, 'shift.copy_week', 'shift', null, null, { fromMonday, toMonday, copied: open.length, locked });
    return { copied: open.length, locked };
  });
}

const ofPeople = <T extends { user_id: string }>(rows: T[], people: UserRow[]): T[] => rows.filter((r) => people.some((u) => u.id === r.user_id));

export interface PublishCheck {
  userId: string;
  userName: string;
  violations: Violation[];
}

/** AZG pre-check of the planned week for the own people (treats shifts as if worked; includes real entries of surrounding days). */
export async function checkWeek(db: DbClient, s: Session, monday: string): Promise<PublishCheck[]> {
  const { org } = s;
  const rules = orgRules(org);
  const sunday = addDays(monday, 6);
  const shifts = await listShifts(db, org.id, addDays(monday, -7), addDays(sunday, 7));
  const users = await plannedPeople(db, s);
  const approvedAbsences = await listOrgAbsences(db, org.id, monday, sunday, 'approved');
  const out: PublishCheck[] = [];
  for (const u of users) {
    const mine = shifts.filter((x) => x.user_id === u.id);
    if (!mine.some((x) => x.date >= monday && x.date <= sunday)) continue;
    const synthetic: TimeEntry[] = mine.map((x) => {
      const startAt = localDateTimeToInstant(x.date, x.start_time, org.time_zone);
      let endAt = localDateTimeToInstant(x.date, x.end_time, org.time_zone);
      if (endAt <= startAt) endAt = localDateTimeToInstant(addDays(x.date, 1), x.end_time, org.time_zone);
      return { id: `plan-${x.id}`, userId: u.id, date: x.date, startAt, endAt, breakMinutes: x.break_minutes, durationMinutes: null, type: 'work', location: x.location, projectId: x.project_id, note: null, source: 'plan', status: 'open' };
    });
    const months = new Set([monday.slice(0, 7), sunday.slice(0, 7)]);
    const violations: Violation[] = [];
    for (const ym of months) {
      const r = evaluatePeriod({ userId: u.id, year: Number(ym.slice(0, 4)), month: Number(ym.slice(5, 7)), rules, employment: userEmployment(u, rules), entries: synthetic, absences: [], balanceStartMinutes: 0, now: '2100-01-01T00:00:00Z' });
      for (const v of r.violations) if (v.date >= monday && v.date <= sunday && v.severity !== 'info' && v.code !== 'ENTRY_OPEN') violations.push(v);
    }
    for (const x of mine) {
      if (x.date < monday || x.date > sunday) continue;
      const a = approvedAbsences.find((ab) => ab.user_id === u.id && ab.date_from <= x.date && ab.date_to >= x.date);
      if (a) violations.push({ code: 'PLAN_ON_ABSENCE', severity: 'warn', date: x.date, message: `Schicht ${x.start_time}–${x.end_time} geplant trotz genehmigter Abwesenheit (${ABSENCE_LABELS[a.type] ?? a.type}${a.half_day ? ', halber Tag' : ''}).`, legalRef: 'Dienstplan' });
    }
    const seen = new Set<string>();
    out.push({ userId: u.id, userName: u.name, violations: violations.filter((v) => !seen.has(v.code + v.date) && seen.add(v.code + v.date)) });
  }
  return out;
}

export async function publishWeek(db: DbClient, s: Session, actor: AuditActor, monday: string, opts: { force?: boolean; notify?: boolean } = {}): Promise<{ published: number; locked: number; checks: PublishCheck[] }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const sunday = addDays(monday, 6);
  const checks = await checkWeek(db, s, monday);
  const hasErrors = checks.some((c) => c.violations.some((v) => v.severity === 'error'));
  if (hasErrors && !opts.force) return { published: 0, locked: 0, checks };
  const team = await plannedPeople(db, s);
  const { published, locked } = await inTx(db, async (c) => {
    const drafts = ofPeople(await listShifts(c, s.org.id, monday, sunday), team).filter((x) => x.status === 'draft');
    const split = await splitByLock(c, s, drafts);
    const { rows } = await c.query(`update zt_shifts set status = 'published', updated_at = now() where org_id = $1 and deleted_at is null and status = 'draft' and id = any($2::uuid[]) returning id`, [s.org.id, split.open.map((x) => x.id)]);
    await audit(c, actor, s.org.id, 'shift.publish', 'shift', null, null, { monday, published: rows.length, locked: split.locked, forced: hasErrors });
    return { published: rows.length, locked: split.locked };
  });
  if (opts.notify !== false && published) {
    const shifts = await listShifts(db, s.org.id, monday, sunday);
    const byUser = new Map<string, ShiftRow[]>();
    for (const sh of shifts) if (sh.status === 'published') byUser.set(sh.user_id, [...(byUser.get(sh.user_id) ?? []), sh]);
    const appName = (s.org.theme as { appName?: string })?.appName || s.org.name;
    for (const [uid, list] of byUser) {
      const u = team.find((x) => x.id === uid);
      if (!u) continue;
      const lines = list.map((x) => `${WEEKDAYS_SHORT[new Date(x.date + 'T00:00:00Z').getUTCDay() === 0 ? 6 : new Date(x.date + 'T00:00:00Z').getUTCDay() - 1]} ${fmtDate(x.date, { year: false })}  ${x.start_time}–${x.end_time}  Pause ${x.break_minutes} min  ${LOCATION_LABELS[x.location]}${x.note ? '  · ' + x.note : ''}`);
      const text = `Hallo ${u.name.split(' ')[0]},\n\ndein Dienstplan für ${isoWeekKey(monday).replace('-W', ' KW ')} (${fmtDate(monday)}–${fmtDate(sunday)}):\n\n${lines.join('\n')}\n\nIn ${appName} kannst du geplante Tage mit einem Tipp als gearbeitet übernehmen, wenn alles wie geplant war – Abweichungen bitte stempeln oder nachtragen.\n${env.appUrl}/app/woche?d=${monday}`;
      await sendMail({ to: u.email, subject: `Dienstplan ${isoWeekKey(monday).replace('-W', ' KW ')} – ${s.org.name}`, text, html: layout('Dein Dienstplan', `<pre style="white-space:pre-wrap;font:inherit">${escapeHtml(text)}</pre>`, { name: appName, color: (s.org.theme as { primary?: string })?.primary }), template: 'roster_published', orgId: s.org.id });
    }
  }
  return { published, locked, checks };
}

/** Employee (or manager for a team member): create time entries from published shifts of a day/range without entries. */
export async function adoptPlan(db: DbClient, s: Session, actor: AuditActor, from: string, to: string, targetUserId?: string): Promise<{ created: number; skipped: number }> {
  const { id: userId } = await assertCanManage(db, s, targetUserId);
  const today = toISODate(new Date(), s.org.time_zone);
  if (to > today) to = today;
  if (from > to) return { created: 0, skipped: 0 };
  return withUserLock(db, userId, async (c) => {
    const { due, skipped } = await dueShifts(c, s.org, userId, from, to);
    // all or nothing: either every day of the range can still be booked or none is
    for (const { sh } of due) await assertRangeEditable(c, s, userId, sh.date, sh.date);
    for (const { sh, startAt, endAt } of due) {
      const row = await insertEntry(c, s.org.id, userId, s.user.id, { date: sh.date, startAt, endAt, breakMinutes: sh.break_minutes, durationMinutes: null, type: 'work', location: sh.location, projectId: sh.project_id, note: sh.note ? `Plan: ${sh.note}` : 'wie geplant', source: 'plan' });
      await c.query(`update zt_shifts set adopted_entry_id = $2 where id = $1`, [sh.id, row.id]);
      await audit(c, actor, s.org.id, 'plan.adopt', 'time_entry', row.id, null, { shiftId: sh.id, date: sh.date, minutes: minutesBetween(startAt, endAt) - sh.break_minutes });
    }
    return { created: due.length, skipped };
  });
}

/** Days on which the plan does not count: `off` = approved for the whole day, `undecided` = half days and open requests. */
async function daysWithoutPlan(db: DbClient, org: OrgRow, userId: string, from: string, to: string) {
  const absences = (await listAbsences(db, org.id, userId, from, to)).filter((a) => a.status !== 'rejected');
  const timer = await getTimer(db, userId);
  const clockFrom = timer?.org_id === org.id ? toISODate(timer.started_at, org.time_zone) : null;
  const on = (date: string, whole: boolean) => absences.some((a) => a.date_from <= date && a.date_to >= date && (a.status === 'approved' && !a.half_day) === whole);
  return { off: (date: string) => on(date, true), undecided: (date: string) => on(date, false), clock: (date: string) => !!clockFrom && date >= clockFrom };
}

/**
 * Published shifts that are over and can become bookings: not taken over before, not on a day with a work entry, a
 * whole day off or a running clock. Without the person (`auto`) half days off and open requests wait as well.
 * Call it while the person is locked, so that nothing else books them in between.
 */
async function dueShifts(c: DbClient, org: OrgRow, userId: string, from: string, to: string, auto = false): Promise<{ due: Array<{ sh: ShiftRow; startAt: string; endAt: string }>; skipped: number }> {
  const shifts = (await listShifts(c, org.id, from, to, userId)).filter((x) => x.status === 'published');
  const entries = await listEntries(c, org.id, userId, from, to);
  const without = await daysWithoutPlan(c, org, userId, from, to);
  const today = toISODate(new Date(), org.time_zone);
  const due: Array<{ sh: ShiftRow; startAt: string; endAt: string }> = [];
  for (const sh of shifts) {
    if (sh.adopted_entry_id || entries.some((e) => e.date === sh.date && e.type === 'work')) continue;
    if (without.off(sh.date) || without.clock(sh.date) || (auto && without.undecided(sh.date))) continue;
    const startAt = localDateTimeToInstant(sh.date, sh.start_time, org.time_zone);
    let endAt = localDateTimeToInstant(sh.date, sh.end_time, org.time_zone);
    if (endAt <= startAt) endAt = localDateTimeToInstant(addDays(sh.date, 1), sh.end_time, org.time_zone);
    if (sh.date === today && new Date(endAt) > new Date()) continue; // shift not over yet
    due.push({ sh, startAt, endAt });
  }
  return { due, skipped: shifts.length - due.length };
}

/** Week view data for the planner. */
export async function weekPlan(db: DbClient, s: Session, monday: string) {
  const users = await plannedPeople(db, s);
  const shifts = ofPeople(await listShifts(db, s.org.id, monday, addDays(monday, 6)), users);
  const prevWeekCount = ofPeople(await listShifts(db, s.org.id, addDays(monday, -7), addDays(monday, -1)), users).length;
  const ids = new Set(users.map((u) => u.id));
  const absences = (await listOrgAbsences(db, s.org.id, monday, addDays(monday, 6))).filter((a) => ids.has(a.user_id) && a.status !== 'rejected');
  return { users, shifts, absences, prevWeekCount, monday, days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)) };
}

export { weekStart };
export type { UserRow };

/** Per-day plan view for the employee pages (which days are planned, adopted or still adoptable). */
export interface PlanDay {
  shiftId: string;
  start: string;
  end: string;
  breakMinutes: number;
  location: EntryLocation;
  note: string | null;
  adopted: boolean;
  /** shift is published, over, not yet adopted – the user may take it over with one tap */
  adoptable: boolean;
  /** approved day off: the shift does not take place */
  absent: boolean;
}

export async function planForDays(db: DbClient, org: OrgRow, userId: string, from: string, to: string, entries: Array<{ date: string; type: string }>): Promise<Record<string, PlanDay>> {
  const today = toISODate(new Date(), org.time_zone);
  const now = Date.now();
  const shifts = (await listShifts(db, org.id, from, to, userId)).filter((x) => x.status === 'published');
  const without = await daysWithoutPlan(db, org, userId, from, to);
  const out: Record<string, PlanDay> = {};
  for (const sh of shifts) {
    const startAt = localDateTimeToInstant(sh.date, sh.start_time, org.time_zone);
    let endAt = localDateTimeToInstant(sh.date, sh.end_time, org.time_zone);
    if (endAt <= startAt) endAt = localDateTimeToInstant(addDays(sh.date, 1), sh.end_time, org.time_zone);
    const hasWork = entries.some((e) => e.date === sh.date && e.type === 'work');
    const adopted = !!sh.adopted_entry_id || hasWork;
    out[sh.date] = { shiftId: sh.id, start: sh.start_time, end: sh.end_time, breakMinutes: sh.break_minutes, location: sh.location, note: sh.note, adopted, adoptable: !adopted && !without.off(sh.date) && !without.clock(sh.date) && sh.date <= today && new Date(endAt).getTime() <= now, absent: !adopted && without.off(sh.date) };
  }
  return out;
}

/**
 * A whole day off was approved after the night run had booked the plan: these bookings go again and their shifts are
 * open as before. Bookings a person made, confirmed or changed stay; the month check points them out.
 * Call it while the person is locked and the days are known to be editable.
 */
export async function withdrawAutoBookings(c: DbClient, s: Session, actor: AuditActor, a: AbsenceRow): Promise<void> {
  if (a.status !== 'approved' || a.half_day) return;
  const { rows } = await c.query<EntryRow>(
    `update zt_time_entries set deleted_at = now(), updated_at = now()
     where org_id = $1 and user_id = $2 and date between $3 and $4 and deleted_at is null and source = 'plan' and created_by is null and updated_at = created_at returning *`,
    [s.org.id, a.user_id, a.date_from, a.date_to],
  );
  if (!rows.length) return;
  await c.query(`update zt_shifts set adopted_entry_id = null where org_id = $1 and adopted_entry_id = any($2::uuid[])`, [s.org.id, rows.map((r) => r.id)]);
  for (const r of rows) await audit(c, actor, s.org.id, 'plan.auto_withdraw', 'time_entry', r.id, r, { date: r.date, absenceId: a.id });
}

/**
 * Nightly system job: for employees with employment.autoAdoptPlan, published shifts of the last 7 days
 * (yesterday and earlier) without any work entry become time entries (source 'plan'). The employee is
 * informed via the day list ("Plan · gebucht") and can correct the entry as long as the month is open.
 * Nothing is adopted for the current day, for locked months or when any work entry already exists.
 */
export async function autoAdoptPlans(db: DbClient): Promise<{ created: number }> {
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where deleted_at is null`);
  let created = 0;
  for (const org of orgs) {
    const today = toISODate(new Date(), org.time_zone);
    const from = addDays(today, -7);
    const to = addDays(today, -1);
    const users = (await listUsers(db, org.id)).filter((u) => (u.employment as { autoAdoptPlan?: boolean } | null)?.autoAdoptPlan && recordsTime(u));
    for (const u of users) {
      created += await withUserLock(db, u.id, async (c) => {
        let n = 0;
        for (const { sh, startAt, endAt } of (await dueShifts(c, org, u.id, from, to, true)).due) {
          const [period] = await listPeriodsBetween(c, org.id, u.id, sh.date, sh.date);
          if (isLockedStatus(period?.status)) continue;
          const row = await insertEntry(c, org.id, u.id, null, { date: sh.date, startAt, endAt, breakMinutes: sh.break_minutes, durationMinutes: null, type: 'work', location: sh.location, projectId: sh.project_id, note: sh.note ? `Plan (automatisch): ${sh.note}` : 'wie geplant (automatisch)', source: 'plan' });
          await c.query(`update zt_shifts set adopted_entry_id = $2 where id = $1`, [sh.id, row.id]);
          await audit(c, { id: null, email: 'system', ip: null }, org.id, 'plan.auto_adopt', 'time_entry', row.id, null, { shiftId: sh.id, date: sh.date, userId: u.id });
          n++;
        }
        return n;
      });
    }
  }
  return { created };
}
