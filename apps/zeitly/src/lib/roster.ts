import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { getTimer, insertEntry, isLockedStatus, listAbsences, listEntries, listOrgAbsences, listPeriodsBetween, listUsers, projectNames, recordsTime, toAbsence, toEntry, visibleUsers, type AbsenceRow, type EntryRow } from './repo';
import { departmentKept, listPendingShifts, listPublishedShifts, listShifts, shiftVersion, type ShiftRow, type ShiftVersion } from './repo-v2';
import { assertRangeEditable, editRanges, inTx, lockedError, lockedMonths, lockUsers, withUserLock } from './locks';
import { orgPlaces, placeFor } from './places';
import { assertCanManage, assertProject, plannedPeople } from './team';
import { contractIn } from '@/domain/stays';
import { evaluatePeriod } from '@/domain/rules';
import { isYouth } from '@/domain/youth';
import type { EntryLocation, OrgRules, TimeEntry, Violation } from '@/domain/types';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { addDays, formatMinutes, isoWeekday, isoWeekKey, localDateTimeToInstant, minutesBetween, toISODate, weekStart } from '@/domain/time';
import { shiftAtHand } from '@/domain/today';
import { hello, mailPerson } from './mail-person';
import { limitText, monthLoads, overLimit, type MonthLoad } from './month-limit';
import { trialOf } from './trial';
import { listAvailability } from './availability';
import { listContractDates } from './contract-dates';
import { availabilityFor } from '@/domain/availability';
import { env } from './env';
import { de, type Translate } from '@/i18n/core';
import { ABSENCE_LABELS, availabilityText, fmtDate, lacksText, placeText, WEEKDAYS_SHORT } from './format';
import { endUnqualifiedOffers, heldBy, listQualifications, lockQualifications, needsOf, needsSchema } from './qualifications';
import { lacking } from '@/domain/qualifications';

import { clockTime, isoDate } from '@/domain/fields';
import { currentPlace, placeSchema } from '@/domain/places';

export const shiftSchema = z.object({
  id: z.string().uuid().optional(),
  userId: z.string().uuid(),
  date: isoDate,
  start: clockTime,
  end: clockTime,
  breakMinutes: z.number().int().min(0).max(600).default(30),
  location: placeSchema.default('office'),
  projectId: z.string().uuid().nullable().optional(),
  note: z.string().max(300).nullable().optional(),
  /** Qualifications it takes; left out: as it was. */
  needs: needsSchema.optional(),
  /** More days on which a new shift is needed just the same. */
  also: z.array(isoDate).max(31).optional(),
  /** More people who get a new shift just the same, on each of the days. */
  people: z.array(z.string().uuid()).max(100).optional(),
  /** Second part of a new shift on the same day, after a longer pause. Place and project left out: as in the first. */
  second: z.object({ start: clockTime, end: clockTime, breakMinutes: z.number().int().min(0).max(600).default(0), location: placeSchema.optional(), projectId: z.string().uuid().nullable().optional() }).optional(),
});
/** All days a new shift is planned for. */
export const daysOf = (input: Pick<ShiftInput, 'date' | 'also'>): string[] => Array.from(new Set([input.date, ...(input.also ?? [])])).sort();
export type ShiftInput = z.infer<typeof shiftSchema>;

export function shiftNetMinutes(s: Pick<ShiftRow, 'start_time' | 'end_time' | 'break_minutes'>): number {
  const [sh, sm] = s.start_time.split(':').map(Number);
  const [eh, em] = s.end_time.split(':').map(Number);
  let gross = eh * 60 + em - (sh * 60 + sm);
  if (gross <= 0) gross += 24 * 60; // over midnight
  return Math.max(0, gross - s.break_minutes);
}

type Part = { start: string; end: string; breakMinutes: number; location: EntryLocation; projectId: string | null };
type PartInput = Omit<Part, 'location' | 'projectId'> & { location?: EntryLocation; projectId?: string | null };
/** The one or two parts of a shift, checked. */
export function partsOf(input: PartInput & { location: EntryLocation; id?: string; second?: PartInput }): Part[] {
  const first: Part = { start: input.start, end: input.end, breakMinutes: input.breakMinutes, location: input.location, projectId: input.projectId ?? null };
  const second = input.id ? undefined : input.second;
  const parts = second ? [first, { ...second, location: second.location ?? first.location, projectId: second.projectId === undefined ? first.projectId : second.projectId }] : [first];
  if (parts.some((p) => p.start === p.end)) throw new ApiError(400, 'Beginn und Ende sind gleich.');
  if (parts[1] && (parts[0].end < parts[0].start || parts[1].start <= parts[0].end)) throw new ApiError(400, 'Der zweite Teil muss am selben Tag nach dem Ende des ersten beginnen.');
  if (parts.reduce((sum, p) => sum + shiftNetMinutes({ start_time: p.start, end_time: p.end, break_minutes: p.breakMinutes }), 0) > 720) throw new ApiError(400, 'Eine Schicht darf netto nicht länger als 12 Stunden sein (AZG § 9).');
  return parts;
}

export async function upsertShift(db: DbClient, s: Session, actor: AuditActor, input: ShiftInput): Promise<ShiftRow> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  await assertCanManage(db, s, input.userId);
  const parts = partsOf(input);
  for (const p of parts) await assertProject(db, s.org.id, p.projectId);
  const target = { userId: input.userId, from: input.date, to: input.date };
  if (input.id) {
    const found = await getShift(db, s.org.id, input.id);
    if (!found) throw new ApiError(404, 'Schicht nicht gefunden.');
    await assertCanManage(db, s, found.user_id);
    return inTx(db, async (c) => {
      await lockUsers(c, [found.user_id, input.userId]);
      const existing = await lockQualifications(c, s.org.id, input.needs ?? []);
      const before = await currentShift(c, s.org.id, found);
      if (!before) throw new ApiError(404, 'Schicht nicht gefunden.');
      await assertRangeEditable(c, s, before.user_id, before.date, before.date, 'other');
      await assertRangeEditable(c, s, target.userId, target.from, target.to, 'other');
      const location = placeFor(s.org, input.location, before.location);
      const known = knownVersion(before);
      const next: ShiftVersion = { userId: input.userId, date: input.date, start: input.start, end: input.end, breakMinutes: input.breakMinutes, location, projectId: input.projectId ?? null, note: input.note || null };
      // back to what employees know: nothing is left to publish
      const unchanged = !!known && sameVersion(known, next);
      const { rows } = await c.query<ShiftRow>(`update zt_shifts set user_id = $3, date = $4, start_time = $5, end_time = $6, break_minutes = $7, location = $8, project_id = $9, note = $10, status = $11, published = $12, needs = coalesce($13::uuid[], needs), removed = false, department_id = $14, updated_at = now() where org_id = $1 and id = $2 returning *`, [s.org.id, input.id, next.userId, next.date, next.start, next.end, next.breakMinutes, next.location, next.projectId, next.note, unchanged ? 'published' : 'draft', unchanged || !known ? null : JSON.stringify(known), needsOf(input.needs, existing, before.needs), await departmentKept(c, s.org.id, before, next.userId)]);
      if (input.needs) await endUnqualifiedOffers(c, before.id);
      await audit(c, actor, s.org.id, 'shift.update', 'shift', before.id, before, rows[0]);
      return rows[0];
    });
  }
  const places = parts.map((p) => placeFor(s.org, p.location));
  const days = daysOf(input);
  const people = Array.from(new Set([input.userId, ...(input.people ?? [])]));
  for (const id of people.slice(1)) await assertCanManage(db, s, id);
  // all of the days and people, or none
  const ranges = people.flatMap((userId) => days.map((d) => ({ userId, from: d, to: d })));
  return editRanges(db, s, ranges, async (c) => {
    const created: ShiftRow[] = [];
    const needs = needsOf(input.needs ?? [], await lockQualifications(c, s.org.id, input.needs ?? []));
    for (const [userId, date, part] of people.flatMap((u) => days.flatMap((d) => parts.map((p, i) => [u, d, { ...p, location: places[i] }] as const)))) {
      const { rows } = await c.query<ShiftRow>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, note, created_by, needs) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`, [s.org.id, userId, date, part.start, part.end, part.breakMinutes, part.location, part.projectId, input.note || null, s.user.id, needs]);
      await audit(c, actor, s.org.id, 'shift.create', 'shift', rows[0].id, null, rows[0]);
      created.push(rows[0]);
    }
    return created[0];
  }, 'other').catch(async (e) => {
    if (people.length > 1 && e instanceof ApiError && e.status === 409) {
      // with several people it has to say whose month is closed
      for (const r of ranges) {
        if (!(await lockedMonths(db, s, r.userId, r.from, r.to)).length) continue;
        const { rows } = await db.query<{ name: string }>(`select name from zt_users where org_id = $1 and id = $2`, [s.org.id, r.userId]);
        throw new ApiError(409, `${rows[0].name}: ${e.message}`, e.details);
      }
    }
    throw e;
  });
}

/** What the employee knows about the shift; null when it was never published. */
export const knownVersion = (x: ShiftRow): ShiftVersion | null => (x.status === 'published' ? shiftVersion(x) : x.published);
export const ahead = (sh: ShiftRow, org: OrgRow) => !sh.removed && !sh.adopted_entry_id && new Date(shiftTimes(sh, org.time_zone).startAt).getTime() > Date.now();
/** What the person knows is what is planned. */
export const settled = (sh: ShiftRow) => sh.status === 'published' && !sh.pending;
export const sameVersion = (a: ShiftVersion, b: ShiftVersion) => (Object.keys(b) as Array<keyof ShiftVersion>).every((k) => (a[k] || null) === (b[k] || null));

export async function getShift(db: DbClient, orgId: string, id: string): Promise<ShiftRow | null> {
  const { rows } = await db.query<ShiftRow>(`select * from zt_shifts where org_id = $1 and id = $2 and user_id is not null and deleted_at is null`, [orgId, id]);
  return rows[0] ?? null;
}

/** The shift as it is now that its person is locked; refused when it went to somebody else in the meantime. */
export async function currentShift(c: DbClient, orgId: string, found: ShiftRow): Promise<ShiftRow | null> {
  const now = await getShift(c, orgId, found.id);
  if (now && now.user_id !== found.user_id) throw new ApiError(409, 'Die Schicht wurde gerade geändert. Bitte neu laden.');
  return now;
}

/** A shift that employees know stays in their plan until the next publication tells them (`pending`). */
export async function deleteShift(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<{ pending: boolean }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const found = await getShift(db, s.org.id, id);
  if (!found) return { pending: false };
  await assertCanManage(db, s, found.user_id);
  return withUserLock(db, found.user_id, async (c) => {
    const before = await currentShift(c, s.org.id, found);
    if (!before) return { pending: false };
    await assertRangeEditable(c, s, before.user_id, before.date, before.date, 'other');
    const known = knownVersion(before);
    if (known) await c.query(`update zt_shifts set status = 'draft', removed = true, published = $3, updated_at = now() where org_id = $1 and id = $2`, [s.org.id, id, JSON.stringify(known)]);
    else await c.query(`update zt_shifts set deleted_at = now(), updated_at = now() where org_id = $1 and id = $2`, [s.org.id, id]);
    await audit(c, actor, s.org.id, 'shift.delete', 'shift', id, before, null);
    return { pending: !!known };
  });
}

/**
 * Whole-week actions touch many people: shifts in closed months are left out and counted, the rest goes ahead.
 * When nothing else is left the action is refused like any other change to a closed month, unless `orNone` says that
 * there is more to do.
 */
export async function splitByLock<T extends { user_id: string; date: string }>(c: DbClient, s: Session, items: T[], places: (x: T) => Array<{ user_id: string; date: string }> = (x) => [x], orNone = false): Promise<{ open: T[]; locked: number }> {
  await lockUsers(c, items.flatMap(places).map((x) => x.user_id));
  const open: T[] = [];
  const closed = new Map<string, Awaited<ReturnType<typeof lockedMonths>>>();
  let locked = 0;
  for (const x of items) {
    let shut = false;
    for (const p of places(x)) {
      const key = `${p.user_id}:${p.date.slice(0, 7)}`;
      if (!closed.has(key)) closed.set(key, await lockedMonths(c, s, p.user_id, p.date, p.date));
      shut ||= !!closed.get(key)?.length;
    }
    if (shut) locked++;
    else open.push(x);
  }
  if (locked && !open.length && !orNone) {
    const rows = Array.from(closed.values()).flat();
    throw lockedError(s, rows.filter((r, i) => rows.findIndex((o) => o.year === r.year && o.month === r.month) === i), 'other');
  }
  return { open, locked };
}

export const ofPeople = <T extends { user_id: string }>(rows: T[], people: UserRow[]): T[] => rows.filter((r) => people.some((u) => u.id === r.user_id));

export interface PublishCheck {
  userId: string;
  userName: string;
  violations: Violation[];
  /** under 18: fewer findings with the rule for hotels and restaurants */
  hospitality?: true;
  /** the same with the rule for companies with several shifts */
  youthShifts?: true;
}

/** AZG pre-check of the planned week for the own people (treats shifts as if worked). */
export async function checkWeek(db: DbClient, s: Session, monday: string): Promise<PublishCheck[]> {
  const { org } = s;
  const rules = orgRules(org);
  const sunday = addDays(monday, 6);
  // three weeks before: a rest across Sunday may already belong to an earlier week
  const shifts = await listShifts(db, org.id, addDays(monday, -21), addDays(sunday, 7));
  const users = await plannedPeople(db, s);
  const approvedAbsences = await listOrgAbsences(db, org.id, monday, sunday, 'approved');
  const wishes = await listAvailability(db, org.id, users.map((u) => u.id), monday, addDays(sunday, 1));
  const qualifications = await listQualifications(db, org.id);
  const held = qualifications.length ? await heldBy(db, org.id, users.map((u) => u.id)) : {};
  const terms = new Map((await listContractDates(db, org.id, users.map((u) => u.id))).filter((d) => d.kind === 'fixed_term' && !d.done).map((d) => [d.userId, d.due]));
  const loads = new Map<string, Map<string, MonthLoad>>();
  for (const ym of new Set([monday.slice(0, 7), sunday.slice(0, 7)])) loads.set(ym, await monthLoads(db, org, users, ym));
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
    const employment = userEmployment(u, rules);
    // under 18 the days at vocational school count for the week
    const school = isYouth(employment, monday) ? approvedAbsences.filter((a) => a.user_id === u.id && a.type === 'training').map(toAbsence) : [];
    const violations: Violation[] = [];
    const evaluate = (ym: string, by: OrgRules) => evaluatePeriod({ userId: u.id, year: Number(ym.slice(0, 4)), month: Number(ym.slice(5, 7)), rules: by, employment: contractIn(employment, ym), entries: synthetic, absences: school, balanceStartMinutes: 0, now: '2100-01-01T00:00:00Z' });
    const youth = (list: Violation[]) => list.filter((v) => v.code.startsWith('YOUTH_') && v.date >= monday && v.date <= sunday).length;
    let hospitality = false;
    let youthShifts = false;
    for (const ym of months) {
      const r = evaluate(ym, rules);
      const fewer = (by: Partial<OrgRules>) => youth(r.violations) > 0 && youth(evaluate(ym, { ...rules, ...by }).violations) < youth(r.violations);
      if (!rules.youthHospitality) hospitality ||= fewer({ youthHospitality: true });
      if (!rules.youthShifts) youthShifts ||= fewer({ youthShifts: true });
      for (const v of r.violations) if (v.date >= monday && v.date <= sunday && v.severity !== 'info' && !['ENTRY_OPEN', 'ENTRY_ON_ABSENCE_DAY', 'FLEX_CORE', 'SPLIT_REST'].includes(v.code)) violations.push(v); // whoever plans a shift decides when it is
    }
    for (const x of mine) {
      if (x.date < monday || x.date > sunday) continue;
      const a = approvedAbsences.find((ab) => ab.user_id === u.id && ab.date_from <= x.date && ab.date_to >= x.date);
      if (a) violations.push({ code: 'PLAN_ON_ABSENCE', severity: 'warn', date: x.date, message: `Schicht ${x.start_time}–${x.end_time} geplant trotz genehmigter Abwesenheit (${ABSENCE_LABELS[a.type] ?? a.type}${a.minutes ? `, ${formatMinutes(a.minutes)} h` : a.half_day ? ', halber Tag' : ''}).`, legalRef: 'Dienstplan' });
      const { startDate, endDate } = contractIn(employment, x.date.slice(0, 7));
      const [last, which] = endDate ? [endDate, 'letzten Arbeitstag'] : [terms.get(u.id), 'Ende der Befristung'];
      const outside = startDate && x.date < startDate ? `vor dem Eintritt am ${fmtDate(startDate)}` : last && x.date > last ? `nach dem ${which} am ${fmtDate(last)}` : null;
      if (outside) violations.push({ code: 'PLAN_OUTSIDE_CONTRACT', severity: 'warn', date: x.date, message: `Schicht ${x.start_time}–${x.end_time} liegt ${outside}.`, legalRef: 'Vertrag' });
      // only while the shift can still be planned differently without a change for the person
      const [cannot] = x.status === 'draft' ? availabilityFor(wishes[u.id] ?? [], { date: x.date, start: x.start_time, end: x.end_time }).no : [];
      if (cannot) violations.push({ code: 'PLAN_ON_WISH', severity: 'warn', date: x.date, message: `Schicht ${x.start_time}–${x.end_time} geplant, obwohl die Person nicht kann (${availabilityText(cannot)}).`, legalRef: 'Verfügbarkeit' });
      const lacks = lacking(qualifications, held, u.id, x.needs, x.date);
      if (lacks.length) violations.push({ code: 'PLAN_UNQUALIFIED', severity: 'warn', date: x.date, message: `Schicht ${x.start_time}–${x.end_time} geplant, aber ${lacksText(lacks)}.`, legalRef: 'Qualifikation' });
    }
    for (const [ym, of] of loads) {
      const load = of.get(u.id);
      // on the last shift of this week in that month, and not for a month the week only touches
      const last = mine.filter((x) => x.date.startsWith(ym) && x.date >= monday && x.date <= sunday).map((x) => x.date).sort().at(-1);
      if (load && last && overLimit(load)) violations.push({ code: 'PLAN_MONTH_LIMIT', severity: 'warn', date: last, message: `${limitText(load, ym).replace(/^k/, 'K')}.`, legalRef: 'Geringfügigkeit, § 5 Abs 2 ASVG' });
    }
    // what is about one shift is said for each of the day
    const key = (v: Violation) => v.code + v.date + (v.code.startsWith('PLAN_') ? v.message : '');
    const seen = new Set<string>();
    out.push({ userId: u.id, userName: u.name, violations: violations.filter((v) => !seen.has(key(v)) && seen.add(key(v))), ...(hospitality && { hospitality }), ...(youthShifts && { youthShifts }) });
  }
  return out;
}

/** Wishes and questions about these shifts end where the shift is gone, has another person or another time, so that none comes back later. */
async function closeStale(c: DbClient, orgId: string, ids: string[]): Promise<void> {
  const changed = (who: string) => `x.org_id = $1 and x.shift_id = any($2::uuid[]) and x.status = 'open' and sh.id = x.shift_id and (sh.deleted_at is not null or sh.user_id::text is distinct from ${who} or sh.date::text <> x.offered->>'date' or sh.start_time <> x.offered->>'start' or sh.end_time <> x.offered->>'end')`;
  await c.query(`update zt_shift_handovers x set status = case when sh.deleted_at is null and sh.user_id <> x.user_id then 'done' else 'withdrawn' end, answered_at = now() from zt_shifts sh where ${changed('x.user_id::text')}`, [orgId, ids]);
  await c.query(`update zt_shift_offers x set status = 'withdrawn', answered_at = now() from zt_shifts sh where ${changed(`x.offered->>'userId'`)}`, [orgId, ids]);
}

export interface PublishResult {
  published: number;
  /** Shifts that ended with this publication. */
  removed: number;
  locked: number;
  /** Left out: shifts handed over between teams, which only an admin can publish. */
  foreign: number;
  /** People whose plan changed but whose mail could not be sent. */
  notSent: string[];
  /** How many people got a mail about it. */
  mailed?: number;
  /** Affected people without an e-mail address. */
  noAddress?: string[];
  /** Nothing was published because of the findings in `checks`; `force` publishes all the same. */
  stopped: boolean;
  checks: PublishCheck[];
  /** Weeks after this one with shifts that nobody knows of yet. */
  later?: string[];
}

/** Makes the week known to the employees. Everybody whose plan changed gets a mail that says what is new and what is gone. */
export async function publishWeek(db: DbClient, s: Session, actor: AuditActor, monday: string, opts: { force?: boolean; notify?: boolean } = {}): Promise<PublishResult> {
  const who = await publishers(db, s);
  const { before, after, ...counts } = await publishOnly(db, s, actor, monday, who, !!opts.force);
  const told = opts.notify === false ? { mailed: 0, notSent: [], noAddress: [] } : await tellPlan(db, s, who.team, [{ monday, before, after }]);
  return { ...counts, ...told, later: await laterDrafts(db, s.org.id, [...who.mine], [...who.givers], addDays(monday, 6)) };
}

export interface WeeksPublished extends Pick<PublishResult, 'published' | 'removed' | 'locked' | 'foreign' | 'notSent'> {
  mailed: number;
  noAddress: string[];
  /** Mondays of the weeks that are through. */
  done: string[];
  /** The week whose findings somebody has to look at first; it and those after it are still drafts. */
  stopped: string | null;
  /** What was in the way of the next week, when something was. */
  error: string | null;
}
/** Week by week, each with its own check, and one mail for each person about all of them. */
export async function publishWeeks(db: DbClient, s: Session, actor: AuditActor, mondays: string[]): Promise<WeeksPublished> {
  const who = await publishers(db, s);
  const out = { published: 0, removed: 0, locked: 0, foreign: 0, done: [] as string[], stopped: null as string | null, error: null as string | null };
  const weeks: PlanChange[] = [];
  for (const monday of [...new Set(mondays)].sort()) {
    // the weeks before it are out already, so people hear of them whatever happens here
    const r = await publishOnly(db, s, actor, monday, who, false).catch((e: unknown) => {
      if (!(e instanceof ApiError)) console.error('[publish]', e);
      out.error = e instanceof ApiError ? e.message : 'Das hat nicht funktioniert. Bitte noch einmal versuchen.';
      return null;
    });
    if (!r) break;
    if (r.stopped) {
      out.stopped = monday;
      break;
    }
    for (const k of ['published', 'removed', 'locked', 'foreign'] as const) out[k] += r[k];
    out.done.push(monday);
    weeks.push({ monday, before: r.before, after: r.after });
  }
  return { ...out, ...(await tellPlan(db, s, who.team, weeks)) };
}

async function publishers(db: DbClient, s: Session) {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const team = await plannedPeople(db, s);
  // a shift can also be taken from somebody who has left or records no time any more
  return { team, mine: new Set(team.map((u) => u.id)), givers: new Set((await visibleUsers(db, s.user, { includeInactive: true })).map((u) => u.id)) };
}

async function tellPlan(db: DbClient, s: Session, team: UserRow[], weeks: PlanChange[]): Promise<{ mailed: number; notSent: string[]; noAddress: string[] }> {
  const out = { mailed: 0, notSent: [] as string[], noAddress: [] as string[] };
  for (const u of team) {
    const outcome = await mailPlan(db, s, u, weeks.map((w) => ({ monday: w.monday, before: ofPeople(w.before, [u]), after: ofPeople(w.after, [u]) })));
    if (outcome === 'ok') out.mailed++;
    else if (outcome !== 'same') (outcome === 'no_address' ? out.noAddress : out.notSent).push(u.name);
  }
  return out;
}

async function publishOnly(db: DbClient, s: Session, actor: AuditActor, monday: string, { mine, givers }: { mine: Set<string>; givers: Set<string> }, force: boolean) {
  const sunday = addDays(monday, 6);
  const places = (x: ShiftRow) => [...(x.removed ? [] : [{ user_id: x.user_id, date: x.date }]), ...(x.published ? [{ user_id: x.published.userId, date: x.published.date }] : [])];
  return inTx(db, async (c) => {
    // what is checked is what gets published: from here on nobody changes a shift of these people
    await lockUsers(c, [...Array.from(mine), ...(await listPendingShifts(c, s.org.id, monday, sunday)).flatMap(places).map((p) => p.user_id)]);
    const waiting = (await listPendingShifts(c, s.org.id, monday, sunday)).filter((x) => places(x).some((p) => mine.has(p.user_id)));
    const pending = waiting.filter((x) => (x.removed || mine.has(x.user_id)) && (!x.published || givers.has(x.published.userId)));
    const foreign = waiting.length - pending.length;
    const checks = await checkWeek(c, s, monday);
    // a shift can move to another week, where only its person has to be looked at
    const moved = pending.filter((x) => !x.removed && (x.date < monday || x.date > sunday));
    for (const week of Array.from(new Set(moved.map((x) => weekStart(x.date)))).sort()) {
      for (const found of await checkWeek(c, s, week)) {
        if (!found.violations.length || !moved.some((x) => x.user_id === found.userId && weekStart(x.date) === week)) continue;
        const same = checks.find((k) => k.userId === found.userId);
        if (same) {
          same.violations.push(...found.violations);
          if (found.hospitality) same.hospitality = true;
          if (found.youthShifts) same.youthShifts = true;
        }
        else checks.push(found);
      }
    }
    const findings = checks.some((k) => k.violations.length);
    if (findings && !force) return { published: 0, removed: 0, locked: 0, foreign, stopped: true, checks, before: [], after: [] };
    const { open, locked } = await splitByLock(c, s, pending, places);
    const dates = [monday, sunday, ...open.flatMap(places).map((p) => p.date)].sort();
    const range = [dates[0], dates[dates.length - 1]] as const;
    const before = await listPublishedShifts(c, s.org.id, ...range);
    const ids = open.map((x) => x.id);
    const { rows: gone } = await c.query(`update zt_shifts set deleted_at = now(), updated_at = now() where org_id = $1 and deleted_at is null and removed and id = any($2::uuid[]) returning id`, [s.org.id, ids]);
    // a booking belongs to the person and day it was made for; at its new place the shift is still to be worked
    const { rows } = await c.query(
      `update zt_shifts set status = 'published', published = null, updated_at = now(),
         adopted_entry_id = case when published is null or (published->>'userId' = user_id::text and published->>'date' = date::text) then adopted_entry_id end
       where org_id = $1 and deleted_at is null and not removed and status = 'draft' and id = any($2::uuid[]) returning id`,
      [s.org.id, ids],
    );
    await closeStale(c, s.org.id, ids);
    await audit(c, actor, s.org.id, 'shift.publish', 'shift', null, null, { monday, published: rows.length, removed: gone.length, locked, foreign, forced: findings });
    return { published: rows.length, removed: gone.length, locked, foreign, stopped: false, checks, before, after: await listPublishedShifts(c, s.org.id, ...range) };
  });
}

/** Mondays of the next weeks that have something this person can publish, at most a quarter ahead. */
async function laterDrafts(db: DbClient, orgId: string, people: string[], givers: string[], sunday: string): Promise<string[]> {
  const { rows } = await db.query<{ date: string }>(`select distinct to_char(date, 'YYYY-MM-DD') as date from zt_shifts where org_id = $1 and user_id = any($2::uuid[]) and date > $3 and date <= $4 and deleted_at is null and status = 'draft' and (published is null or published->>'userId' = any($5::text[]))`, [orgId, people, sunday, addDays(sunday, 91), givers]);
  return Array.from(new Set(rows.map((r) => weekStart(r.date)))).sort();
}

export function shiftLine(x: ShiftRow, t: Translate = de, project = ''): string {
  return `${t(WEEKDAYS_SHORT[isoWeekday(x.date) - 1])} ${fmtDate(x.date, { year: false })}  ${x.start_time}–${x.end_time}  ${t('Pause {time}', { time: t('{n} min', { n: x.break_minutes }) })}  ${placeText(x.location, t)}${project && `  · ${project}`}${x.note ? '  · ' + x.note : ''}`;
}

/** `before`: the plan people knew. */
export interface PlanChange {
  monday: string;
  before: ShiftRow[];
  after: ShiftRow[];
}
/** One mail about all the weeks that changed for the person, and none when nothing did. */
export async function mailPlan(db: DbClient, s: Session, u: UserRow, all: PlanChange[]): Promise<'ok' | /** nothing has changed for them */ 'same' | 'failed' | 'no_address'> {
  const projects = await projectNames(db, s.org.id, all.flatMap((w) => [...w.before, ...w.after]).map((x) => x.project_id));
  const lacking = (from: ShiftRow[], list: ShiftRow[]) => {
    const same = (x: ShiftRow) => shiftLine(x, undefined, projects.get(x.project_id ?? ''));
    const lines = new Set(list.map(same));
    return from.filter((x) => !lines.has(same(x)));
  };
  const weeks = all.map((w) => ({ ...w, added: lacking(w.after, w.before), gone: lacking(w.before, w.after) })).filter((w) => w.added.length || w.gone.length);
  if (!weeks.length) return 'same';
  if (!u.email) return 'no_address';
  const app = (s.org.theme as { appName?: string })?.appName || s.org.name;
  const sent = await mailPerson(s.org, u, 'roster_published', (t) => {
    const line = (x: ShiftRow) => shiftLine(x, t, projects.get(x.project_id ?? ''));
    const called = (monday: string) => (([year, week]) => t('{year} KW {week}', { year, week }))(isoWeekKey(monday).split('-W'));
    const parts = [hello(u.name, t)];
    for (const { monday, before, after, added, gone } of weeks) {
      const sunday = addDays(monday, 6);
      const span = { week: called(monday), from: fmtDate(monday), to: fmtDate(sunday) };
      const week = after.filter((x) => x.date >= monday && x.date <= sunday);
      const elsewhere = before.length ? [] : added.filter((x) => !week.includes(x));
      if (before.length) parts.push([t('dein Dienstplan wurde geändert:'), ...gone.map((x) => t('entfällt: {shift}', { shift: line(x) })), ...added.map((x) => t('neu: {shift}', { shift: line(x) }))].join('\n'));
      if (elsewhere.length) parts.push([t('neu für dich geplant:'), ...elsewhere.map(line)].join('\n'));
      if (week.length) parts.push(before.length ? t('Damit ist {week} ({from}–{to}) so geplant:', span) : t('dein Dienstplan für {week} ({from}–{to}):', span), week.map(line).join('\n'));
      else if (before.length) parts.push(t('In {week} ({from}–{to}) ist für dich keine Schicht mehr geplant.', span));
    }
    if (weeks.some((w) => w.after.length)) parts.push(t('In {app} kannst du geplante Tage mit einem Tipp als gearbeitet übernehmen, wenn alles wie geplant war – Abweichungen bitte stempeln oder nachtragen.', { app }));
    const week = [weeks[0], ...weeks.slice(1).slice(-1)].map((w) => called(w.monday)).join(' – ');
    const known = weeks.some((w) => w.before.length);
    return {
      subject: `${known ? t('Dienstplan {week} geändert', { week }) : t('Dienstplan {week}', { week })} – ${s.org.name}`,
      title: known ? t('Dein Dienstplan wurde geändert') : t('Dein Dienstplan'),
      text: `${parts.join('\n\n')}\n${env.appUrl}/app/woche?d=${weeks[0].monday}`,
    };
  });
  return sent.ok ? 'ok' : 'failed';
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
      const row = await insertEntry(c, s.org.id, userId, s.user.id, { date: sh.date, startAt, endAt, breakMinutes: sh.break_minutes, durationMinutes: null, type: 'work', location: currentPlace(orgPlaces(s.org), sh.location) ?? sh.location, projectId: sh.project_id, note: sh.note ? `Plan: ${sh.note}` : 'wie geplant', source: 'plan' });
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

export function shiftTimes(sh: Pick<ShiftRow, 'date' | 'start_time' | 'end_time'>, timeZone: string): { startAt: string; endAt: string } {
  const startAt = localDateTimeToInstant(sh.date, sh.start_time, timeZone);
  const endAt = localDateTimeToInstant(sh.date, sh.end_time, timeZone);
  return { startAt, endAt: endAt > startAt ? endAt : localDateTimeToInstant(addDays(sh.date, 1), sh.end_time, timeZone) };
}

type WorkTime = Pick<TimeEntry, 'date' | 'type' | 'startAt' | 'endAt'>;
/** Whether the work of a shift is booked: any work on that day, or with two shifts a day a booking in its hours. */
export function isBooked(sh: ShiftRow, shifts: ShiftRow[], entries: WorkTime[], timeZone: string): boolean {
  const work = entries.filter((e) => e.date === sh.date && e.type === 'work');
  if (!work.length || shifts.filter((x) => x.date === sh.date).length < 2 || work.some((e) => !e.startAt)) return work.length > 0;
  const { startAt, endAt } = shiftTimes(sh, timeZone);
  return work.some((e) => e.startAt! < endAt && (e.endAt ?? '9999') > startAt);
}

/**
 * Published shifts that are over and can become bookings: not taken over before, not booked yet, not on a
 * whole day off or a running clock. Without the person (`auto`) half days off, open requests and shifts that the
 * manager is changing wait as well, and any booking by hand on that day keeps the plan out.
 * Call it while the person is locked, so that nothing else books them in between.
 */
async function dueShifts(c: DbClient, org: OrgRow, userId: string, from: string, to: string, auto = false): Promise<{ due: Array<{ sh: ShiftRow; startAt: string; endAt: string }>; skipped: number }> {
  const shifts = await listPublishedShifts(c, org.id, from, to, userId);
  const entries = (await listEntries(c, org.id, userId, from, to)).map((e) => ({ id: e.id, date: e.date, type: e.type, startAt: e.start_at, endAt: e.end_at }));
  const without = await daysWithoutPlan(c, org, userId, from, to);
  const due: Array<{ sh: ShiftRow; startAt: string; endAt: string }> = [];
  for (const sh of shifts) {
    const { startAt, endAt } = shiftTimes(sh, org.time_zone);
    if (sh.adopted_entry_id || isBooked(sh, shifts, entries, org.time_zone)) continue;
    if (auto && (sh.pending || entries.some((e) => e.date === sh.date && e.type === 'work' && !shifts.some((x) => x.adopted_entry_id === e.id)))) continue;
    if (without.off(sh.date) || without.clock(sh.date) || (auto && without.undecided(sh.date))) continue;
    if (new Date(endAt) > new Date()) continue; // not over yet, also a night shift of yesterday
    due.push({ sh, startAt, endAt });
  }
  return { due, skipped: shifts.length - due.length };
}

/** Week view data for the planner. */
export async function weekPlan(db: DbClient, s: Session, monday: string) {
  const users = await plannedPeople(db, s);
  const shifts = ofPeople(await listShifts(db, s.org.id, monday, addDays(monday, 6)), users);
  const sunday = addDays(monday, 6);
  const ids = new Set(users.map((u) => u.id));
  // what employees still see of shifts that were taken out or moved since
  const outdated = (await listPendingShifts(db, s.org.id, monday, sunday)).flatMap((x) => {
    const p = x.published;
    if (!p || !ids.has(p.userId) || p.date < monday || p.date > sunday || (!x.removed && p.userId === x.user_id && p.date === x.date)) return [];
    return [{ ...p, id: x.id, removed: x.removed, needs: x.needs }];
  });
  const prevWeekCount = ofPeople(await listShifts(db, s.org.id, addDays(monday, -7), addDays(monday, -1)), users).length;
  const absences = (await listOrgAbsences(db, s.org.id, monday, addDays(monday, 6))).filter((a) => ids.has(a.user_id) && a.status !== 'rejected');
  const availability = await listAvailability(db, s.org.id, Array.from(ids), monday, sunday);
  const qualifications = await listQualifications(db, s.org.id);
  const held = qualifications.length ? await heldBy(db, s.org.id, Array.from(ids)) : {};
  return { qualifications, held, users, shifts, outdated, absences, availability, prevWeekCount, monday, days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)) };
}

export { weekStart };
export type { UserRow };

/** One published shift on the employee pages: planned, booked or still to be taken over. */
export interface PlanDay {
  shiftId: string;
  start: string;
  end: string;
  endAt: string;
  breakMinutes: number;
  location: EntryLocation;
  projectId: string | null;
  /** its name */
  project: string | null;
  note: string | null;
  adopted: boolean;
  /** shift is published, over, not yet adopted – the user may take it over with one tap */
  adoptable: boolean;
  /** approved day off: the shift does not take place */
  absent: boolean;
}

/** The published shifts of each day in the order of the day; most days have one, split duties two. */
export async function planForDays(db: DbClient, org: OrgRow, userId: string, from: string, to: string, entries: WorkTime[]): Promise<Record<string, PlanDay[]>> {
  const today = toISODate(new Date(), org.time_zone);
  const now = Date.now();
  const shifts = await listPublishedShifts(db, org.id, from, to, userId);
  const without = await daysWithoutPlan(db, org, userId, from, to);
  const projects = await projectNames(db, org.id, shifts.map((x) => x.project_id));
  const out: Record<string, PlanDay[]> = {};
  for (const sh of shifts) {
    const { endAt } = shiftTimes(sh, org.time_zone);
    const adopted = !!sh.adopted_entry_id || isBooked(sh, shifts, entries, org.time_zone);
    (out[sh.date] ??= []).push({ shiftId: sh.id, start: sh.start_time, end: sh.end_time, endAt, breakMinutes: sh.break_minutes, location: sh.location, projectId: sh.project_id, project: projects.get(sh.project_id ?? '') ?? null, note: sh.note, adopted, adoptable: !adopted && !without.off(sh.date) && !without.clock(sh.date) && sh.date <= today && new Date(endAt).getTime() <= now, absent: !adopted && without.off(sh.date) });
  }
  return out;
}

/** The plan of the week before and after today; the days before may lie in last month, with their bookings. */
export async function planAround(db: DbClient, org: OrgRow, userId: string, today: string): Promise<Record<string, PlanDay[]>> {
  const [from, to] = [addDays(today, -7), addDays(today, 7)];
  return planForDays(db, org, userId, from, to, (await listEntries(db, org.id, userId, from, to)).map(toEntry));
}

/** The next day with a shift that takes place. Rosters are published weeks ahead, and people want to know then. */
export async function nextPlanned(db: DbClient, org: OrgRow, userId: string, today: string): Promise<{ date: string; shifts: PlanDay[]; /** the days after it */ later: Array<{ date: string; shifts: PlanDay[] }> } | null> {
  const plan = await planForDays(db, org, userId, addDays(today, 1), addDays(today, 28), []);
  const [next, ...later] = Object.keys(plan).sort().map((date) => ({ date, shifts: plan[date].filter((p) => !p.absent) })).filter((d) => d.shifts.length);
  return next ? { ...next, later } : null;
}

/** The shift that a clock started now would be for, without the days around it. */
export async function shiftNow(db: DbClient, org: OrgRow, userId: string): Promise<PlanDay | undefined> {
  const now = new Date();
  const today = toISODate(now, org.time_zone);
  const plan = await planForDays(db, org, userId, addDays(today, -1), today, []);
  return shiftAtHand(plan[addDays(today, -1)] ?? [], plan[today] ?? [], now.toISOString());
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
    if (trialOf(org)?.over) continue;
    // one company or person with a problem never stops the others
    created += await adoptForOrg(db, org).catch((e) => {
      console.warn('[auto-adopt] company skipped', org.id, e instanceof Error ? e.message : e);
      return 0;
    });
  }
  return { created };
}

async function adoptForOrg(db: DbClient, org: OrgRow): Promise<number> {
  const today = toISODate(new Date(), org.time_zone);
  const from = addDays(today, -7);
  const to = addDays(today, -1);
  let created = 0;
  const users = (await listUsers(db, org.id)).filter((u) => (u.employment as { autoAdoptPlan?: boolean } | null)?.autoAdoptPlan && recordsTime(u));
  for (const u of users) {
    created += await withUserLock(db, u.id, async (c) => {
      let n = 0;
      for (const { sh, startAt, endAt } of (await dueShifts(c, org, u.id, from, to, true)).due) {
        const [period] = await listPeriodsBetween(c, org.id, u.id, sh.date, sh.date);
        if (isLockedStatus(period?.status)) continue;
        const row = await insertEntry(c, org.id, u.id, null, { date: sh.date, startAt, endAt, breakMinutes: sh.break_minutes, durationMinutes: null, type: 'work', location: currentPlace(orgPlaces(org), sh.location) ?? sh.location, projectId: sh.project_id, note: sh.note ? `Plan (automatisch): ${sh.note}` : 'wie geplant (automatisch)', source: 'plan' });
        await c.query(`update zt_shifts set adopted_entry_id = $2 where id = $1`, [sh.id, row.id]);
        await audit(c, { id: null, email: 'system', ip: null }, org.id, 'plan.auto_adopt', 'time_entry', row.id, null, { shiftId: sh.id, date: sh.date, userId: u.id });
        n++;
      }
      return n;
    }).catch((e) => {
      console.warn('[auto-adopt] person skipped', u.id, e instanceof Error ? e.message : e);
      return 0;
    });
  }
  return created;
}
