import 'server-only';
import type { DbClient } from '@/db/client';
import { availabilityFor } from '@/domain/availability';
import { byName } from '@/domain/by-name';
import { isYouth } from '@/domain/youth';
import { contractOn } from '@/domain/contract';
import { isDriver } from '@/domain/driver';
import { holidayMap } from '@/domain/holidays';
import { evaluatePeriod } from '@/domain/rules';
import { dailyTargetMinutes } from '@/domain/workday';
import { addDays, isoWeekday, localDateTimeToInstant, minutesBetween, toISODate, toLocalTime, weekStart } from '@/domain/time';
import type { Employment, EntryLocation, TimeEntry, Violation } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { listAvailability } from './availability';
import { env } from './env';
import { handoverOf } from './handover-mode';
import { de, type Translate } from '@/i18n/core';
import { whereOf } from '@/domain/places';
import { ABSENCE_LABELS, availabilityText, fmtDate, fmtDateLong, fmtH, lacksText, placeLabel, placeText, partOfDay } from './format';
import { heldBy, listQualifications } from './qualifications';
import { lacking } from '@/domain/qualifications';
import { inTx, lockedMonths, lockUsers } from './locks';
import { mailTo } from './mail';
import { limitText, monthLoads, overLimit } from './month-limit';
import { hello, mailPerson } from './mail-person';
import { dutiesLeft } from './oncall';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { isForgotten } from './open-points';
import { netOf, offOn, planEntry, workOf } from './work-ahead';
import { getUser, listAbsences, listEntriesOf, listOrgAbsences, listUsers, projectNames, recordsTime, toAbsence, toEntry, visibleUsers, type AbsenceRow, type EntryRow, type TimerRow } from './repo';
import { departmentKept, listPublishedShifts, listShifts, shiftVersion, type ShiftRow, type ShiftVersion } from './repo-v2';
import { getShift, isBooked, knownVersion, mailPlan, ofPeople, sameVersion, shiftLine, shiftTimes } from './roster';
import { settleSwaps } from './swap-end';
import { listDepartments, worksFor } from './departments';
import { getOpenShift, listOpenShifts, lockShifts, openLike, openShiftOf, passOn, plansFor, sameKind } from './open-shifts';
import { shiftMinutes } from './period';
import { assertCanManage, leadsOf, managersOf, plannedPeople } from './team';

/**
 * Somebody drops out, or a shift is planned without a person: who may and can take it, giving it to one person, or asking
 * several at once; then the first who agrees has it.
 */

const GONE = 'Schicht nicht gefunden.';
const CHANGED = 'Die Schicht wurde inzwischen geändert oder schon vergeben. Bitte schau auf den neuen Stand.';
const STARTED = 'Die Schicht hat schon begonnen. Bitte direkt jemanden einteilen.';

export interface Candidate {
  userId: string;
  name: string;
  /** ok = nothing speaks against it; ask = possible, with something to know; no = not possible. */
  fit: 'ok' | 'ask' | 'no';
  reasons: string[];
  /** Entered that they would like to work then. */
  wants: boolean;
  /** Was planned or worked at this place or for this project in the last months. */
  knowsPlace: boolean;
  /** Qualifications they have like the person who drops out; empty where the shift itself says what it needs. */
  shares: string[];
  /** By contract the day is a working day anyway, without a shift in the plan. */
  worksAnyway: boolean;
  /** Hours of the week with this shift, next to those of the contract. */
  weekMinutes: number;
  contractMinutes: number;
  /** Name of their department when it is another one than that of the shift's person. */
  otherDepartment: string | null;
  hasEmail: boolean;
  phone: string | null;
  /** The manager who is looking. */
  self: boolean;
  offer: 'open' | 'declined' | null;
  /** The open offer comes from the colleague's wish, not from whoever plans. */
  fromWish: boolean;
}

/** Somebody of another team. Why they might not want to or cannot is for their own manager; they are asked and decide themselves. */
export interface OtherCandidate extends Pick<Candidate, 'userId' | 'name' | 'hasEmail' | 'offer'> {
  fit: 'ok' | 'ask';
  /** Their own manager, null without one. */
  lead: string | null;
  department: string | null;
  /** What they can do as well as the person who has the shift. */
  shares: string[];
}

/** Everything about these people around the shift that the judgement needs, read once for all. */
export async function surroundings(db: DbClient, org: OrgRow, people: UserRow[], sh: ShiftRow, atOnce: boolean) {
  const monday = weekStart(sh.date);
  // three weeks before, as in the check of the plan: a rest across Sunday may already belong to an earlier week
  const [from, to] = [addDays(monday, -21), addDays(monday, 13)];
  const ids = people.map((u) => u.id);
  const all = await listShifts(db, org.id, from, to);
  const isSame = (k: ShiftRow) => all.some((x) => x.id === k.id && sameVersion(shiftVersion(x), shiftVersion(k)));
  const [shifts, known, entries, absences, availability, timers, closed, there] = [
    ofPeople(all, people).filter((x) => x.id !== sh.id),
    // shifts that have changed since, but that the person still finds in their plan
    (await listPublishedShifts(db, org.id, addDays(sh.date, -1), addDays(sh.date, 1), ids)).filter((k) => k.id !== sh.id && !isSame(k)),
    await listEntriesOf(db, org.id, ids, from, to),
    (await listOrgAbsences(db, org.id, from, to)).filter((a) => a.status !== 'rejected'),
    await listAvailability(db, org.id, ids, sh.date, addDays(sh.date, 1)),
    (await db.query<TimerRow>(`select * from zt_timers where org_id = $1 and user_id = any($2::uuid[])`, [org.id, ids])).rows.filter((t) => !isForgotten(t)),
    (await db.query<{ user_id: string }>(`select user_id from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and year = $3 and month = $4 and status in ('submitted','approved','exported')`, [org.id, ids, Number(sh.date.slice(0, 4)), Number(sh.date.slice(5, 7))])).rows,
    sh.location.startsWith('site:') || sh.project_id
      ? (
          await db.query<{ user_id: string }>(
            `select user_id from zt_shifts where org_id = $1 and user_id = any($2::uuid[]) and ((location = $3 and location like 'site:%') or project_id = $6) and date > $4::date - 120 and id <> $5 and deleted_at is null and not removed
             union select user_id from zt_time_entries where org_id = $1 and user_id = any($2::uuid[]) and ((location = $3 and location like 'site:%') or project_id = $6) and date > $4::date - 120 and deleted_at is null`,
            [org.id, ids, sh.location, sh.date, sh.id, sh.project_id],
          )
        ).rows
      : [],
  ];
  const qualifications = sh.needs.length ? await listQualifications(db, org.id) : [];
  const held = qualifications.length ? await heldBy(db, org.id, ids) : {};
  const loads = await monthLoads(db, org, people, sh.date.slice(0, 7));
  return { atOnce, loads, qualifications, held, shifts, known, entries, absences, availability, timers, closed: new Set(closed.map((r) => r.user_id)), there: new Set(there.map((r) => r.user_id)) };
}
type Surroundings = Awaited<ReturnType<typeof surroundings>>;

/** What the law says about this work in the week of the shift; the average over 17 weeks is left to the monthly review. */
function findings(org: OrgRow, u: UserRow, work: TimeEntry[], sh: ShiftRow, absences: AbsenceRow[]): Violation[] {
  const rules = orgRules(org);
  const monday = weekStart(sh.date);
  const employment = userEmployment(u, rules);
  // under 18 the days at vocational school count for the week
  const school = isYouth(employment, monday) ? absences.filter((a) => a.user_id === u.id && a.type === 'training' && a.status === 'approved').map(toAbsence) : [];
  const months = Array.from(new Set([addDays(sh.date, -1), monday, sh.date, addDays(monday, 7), ...(rules.freeSaturday && isoWeekday(sh.date) === 6 ? [addDays(sh.date, 7)] : [])].map((d) => d.slice(0, 7))));
  const all = months.flatMap((ym) => evaluatePeriod({ userId: u.id, year: Number(ym.slice(0, 4)), month: Number(ym.slice(5, 7)), rules, employment, entries: work, absences: school, balanceStartMinutes: 0, now: '2100-01-01T00:00:00Z' }).violations);
  // a flexitime agreement is about hours people choose themselves, not about a shift they are asked for
  return all.filter((v, i) => v.severity !== 'info' && !['ENTRY_OPEN', 'ENTRY_ON_ABSENCE_DAY', 'SPLIT_REST'].includes(v.code) && !v.code.startsWith('FLEX_') && all.findIndex((x) => x.date === v.date && x.message === v.message) === i);
}

/** Whether this person may and can take the shift. The law and what the shift needs decide about `no`, the person's own wishes never do. */
export function judge(org: OrgRow, u: UserRow, sh: ShiftRow, at: Surroundings): Omit<Candidate, 'shares' | 'otherDepartment' | 'hasEmail' | 'phone' | 'offer' | 'fromWish' | 'self'> {
  const tz = org.time_zone;
  const emp = userEmployment(u, orgRules(org));
  const extra = planEntry(sh, u.id, tz);
  const work = workOf(org, u, at);
  const no: string[] = [];
  const ask: string[] = [];
  if (at.closed.has(u.id)) no.push('der Monat ist schon abgeschlossen');
  const off = offOn(at.absences, u.id, sh.date);
  if (off) no.push(`abwesend (${ABSENCE_LABELS[off.type] ?? off.type})`);
  const lacks = lacking(at.qualifications, at.held, u.id, sh.needs, sh.date);
  if (lacks.length) no.push(lacksText(lacks));
  const clash = work.find((e) => e.startAt && e.endAt && e.startAt < extra.endAt! && e.endAt > extra.startAt!);
  const hours = (e: TimeEntry) => `${toLocalTime(e.startAt!, tz)}–${toLocalTime(e.endAt!, tz)}`;
  if (clash) no.push(clash.id === 'clock' && extra.startAt! < new Date().toISOString() ? 'ist gerade eingestempelt' : `${/^(plan-|clock$)/.test(clash.id) ? 'schon eingeteilt' : 'hat gearbeitet'} ${hours(clash)}`);
  // a shift that has changed is still in the plan the person knows, until the week is published
  for (const k of at.known.filter((x) => x.user_id === u.id)) {
    const t = shiftTimes(k, tz);
    const overlaps = t.startAt < extra.endAt! && t.endAt > extra.startAt!;
    const line = `kennt noch die Schicht ${k.date === sh.date ? '' : `am ${fmtDate(k.date, { year: false })} `}${k.start_time}–${k.end_time}, die Änderung ist nicht veröffentlicht`;
    if (overlaps && at.atOnce) no.push(line);
    else ask.push(line);
  }
  const driver = isDriver(emp);
  if (!no.length && (work.length || isYouth(emp, sh.date) || driver)) {
    const added = findings(org, u, [...work, extra], sh, at.absences);
    if (added.length) {
      const before = new Set(findings(org, u, work, sh, at.absences).map((v) => `${v.code}|${v.date}|${v.message}`));
      // what is wrong with the shift itself is the same for everybody and no reason against a person, other than somebody's
      // age, and a break that only drivers need to be longer
      const own = (code: string) => code.startsWith('YOUTH_') || (code === 'BREAK_MISSING' && driver && sh.break_minutes >= orgRules(org).minBreakMinutes);
      const alone = new Set(findings(org, u, [extra], sh, at.absences).filter((v) => !own(v.code)).map((v) => `${v.code}|${v.date}`));
      for (const v of added) if (!before.has(`${v.code}|${v.date}|${v.message}`) && !alone.has(`${v.code}|${v.date}`)) (v.severity === 'error' ? no : ask).push(v.code === 'FREE_SATURDAY' && v.date > sh.date ? 'Der Samstag danach wäre dann laut Kollektivvertrag frei, ist aber schon geplant.' : `${v.message} (${v.legalRef})`);
    }
  }
  const wishes = availabilityFor(at.availability[u.id] ?? [], { date: sh.date, start: sh.start_time, end: sh.end_time });
  for (const a of wishes.no) ask.push(`kann nicht: ${availabilityText(a)}`);
  for (const a of at.absences.filter((x) => x.user_id === u.id && x.date_from <= sh.date && x.date_to >= sh.date && (x.half_day || x.status === 'requested'))) ask.push(`${ABSENCE_LABELS[a.type] ?? a.type}${partOfDay(a)}${a.status === 'requested' ? ' beantragt' : ''}`);
  if (extra.endAt! > localDateTimeToInstant(addDays(sh.date, 1), '00:00', tz) && offOn(at.absences, u.id, addDays(sh.date, 1))) ask.push('am Tag danach abwesend');
  const second = work.find((e) => e.date === sh.date && e.type === 'work' && e !== clash);
  if (second?.startAt && second.endAt) ask.push(`arbeitet an dem Tag schon ${hours(second)}`);
  const load = at.loads.get(u.id);
  const net = shiftMinutes(sh.start_time, sh.end_time, sh.break_minutes);
  if (load && overLimit(load, net)) ask.push(limitText(load, sh.date, net));
  const monday = weekStart(sh.date);
  const week = work.filter((e) => e.type === 'work' && e.date >= monday && e.date <= addDays(monday, 6)).reduce((sum, e) => sum + netOf(e), 0);
  return { userId: u.id, name: u.name, fit: no.length ? 'no' : ask.length ? 'ask' : 'ok', reasons: no.length ? no : ask, wants: wishes.yes.length > 0, knowsPlace: at.there.has(u.id), worksAnyway: worksAnyway(org, emp, sh.date) && !work.some((e) => e.date === sh.date), weekMinutes: week + netOf(extra), contractMinutes: contractOn(emp, sh.date).weeklyMinutes };
}

/** Whoever has fixed hours works on this day without being in the plan. */
function worksAnyway(org: OrgRow, emp: Employment, date: string): boolean {
  const contract = contractOn(emp, date);
  return contract.targetMode !== 'plan' && !contract.freelance && dailyTargetMinutes(contract, isoWeekday(date)) > 0 && (holidayMap([Number(date.slice(0, 4))], orgRules(org).extraHolidays).get(date)?.factor ?? 0) < 1;
}

export const isEmployed = (org: OrgRow, u: UserRow, date: string) => {
  const emp = userEmployment(u, orgRules(org));
  return u.active && (emp.startDate ?? '') <= date && (emp.endDate ?? '9999') >= date;
};

/** The shift as the manager has it now, if this session may plan it. */
async function plannedShift(db: DbClient, s: Session, id: string): Promise<{ sh: ShiftRow; /** null: an open shift */ owner: UserRow | null; department: string | null }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const sh = await getShift(db, s.org.id, id);
  if (!sh) {
    const open = await openShiftOf(db, s, id);
    return { sh: open, owner: null, department: open.department_id };
  }
  if (sh.removed) throw new ApiError(404, GONE);
  const owner = await assertCanManage(db, s, sh.user_id);
  if (sh.published && sh.published.userId !== sh.user_id) await assertCanManage(db, s, sh.published.userId);
  return { sh, owner, department: sh.department_id ?? owner.department_id };
}

/** With the empty `user_id` of open shifts left out. */
const real = (ids: string[]) => ids.filter(Boolean);
/** Everybody the shift concerns; an open shift has nobody, so it is locked itself. */
async function lockAround(c: DbClient, orgId: string, sh: ShiftRow, more: string[] = []): Promise<void> {
  await lockUsers(c, real([sh.user_id, ...more, ...(sh.published ? [sh.published.userId] : [])]));
  if (!sh.user_id) await lockShifts(c, orgId, [sh.id]);
}
const anyShift = async (db: DbClient, orgId: string, id: string): Promise<ShiftRow | null> => (await getShift(db, orgId, id)) ?? getOpenShift(db, orgId, id);
/** The shift as it is now that it is locked, unless it changed in the meantime. */
async function unchangedShift(c: DbClient, orgId: string, found: ShiftRow, seen: string): Promise<ShiftRow> {
  const sh = await anyShift(c, orgId, found.id);
  if (!sh || sh.removed) throw new ApiError(404, GONE);
  if (!(await isAsSeen(c, sh, seen))) throw new ApiError(409, CHANGED);
  return sh;
}

interface OfferRow {
  id: string;
  org_id: string;
  shift_id: string;
  user_id: string;
  offered: ShiftVersion;
  status: 'open' | 'accepted' | 'declined' | 'withdrawn';
  created_by: string | null;
  created_at: string;
  /** Put by the wish of the person who has the shift; null: by whoever plans. */
  handover_id: string | null;
}
export const offersOf = async (db: DbClient, orgId: string, shiftIds: string[]) => (await db.query<OfferRow>(`select * from zt_shift_offers where org_id = $1 and shift_id = any($2::uuid[]) and status in ('open','declined') order by created_at`, [orgId, shiftIds])).rows;
/** One question is good for all open shifts of the same kind. */
const alike = async (db: DbClient, orgId: string, sh: ShiftRow): Promise<string[]> => (sh.user_id ? [sh.id] : [...new Set([sh.id, ...(await openLike(db, orgId, sh)).map((x) => x.id)])]);
/** An offer is only good for the shift as it was offered, and until it begins. */
export const stillOffered = (o: Pick<OfferRow, 'offered'>, sh: ShiftRow) => !sh.removed && sameVersion(o.offered, shiftVersion(sh));
/** `wish`: shown as a shift the person would like to give away. */
export const seenAs = (sh: ShiftRow, wish: boolean) => JSON.stringify([shiftVersion(sh), !!knownVersion(sh), wish]);
/** Not once the person has taken back the wish that was shown; a wish that came in since changes nothing. */
async function isAsSeen(db: DbClient, sh: ShiftRow, seen: string): Promise<boolean> {
  return seen === seenAs(sh, false) || (seen === seenAs(sh, true) && (await isOffered(db, sh)));
}
const begins = (sh: ShiftRow, org: OrgRow) => new Date(shiftTimes(sh, org.time_zone).startAt).getTime();
export const isOver = (sh: ShiftRow, org: OrgRow) => new Date(shiftTimes(sh, org.time_zone).endAt).getTime() <= Date.now();

export interface Replacement {
  /** The shift as it is shown; giving it away or asking for it is refused once it has changed. */
  seen: string;
  shift: { id: string; /** so many open shifts of this kind, one question is good for all of them */ same: number; date: string; start: string; end: string; breakMinutes: number; location: EntryLocation; project: string | null; note: string | null; /** qualifications it takes, by name */ needs: string[]; /** what the person who has it can do, where the shift needs nothing */ skills: string[]; /** null: nobody has it yet */ person: string | null; /** why the person cannot come, if that is known */ away: string | null; /** the person would like to give it away */ wish: boolean; /** employees know this shift, so a change is told at once */ known: boolean; started: boolean; over: boolean; /** what the law says about the shift itself, whoever works it */ problems: string[] };
  candidates: Candidate[];
  /** There are people in the plans of other teams. */
  teams: boolean;
  /** Who could come from other teams; only when they were looked for. */
  others?: OtherCandidate[];
}

/** Everybody who works by a roster here but is planned by somebody else; nobody for admins, who plan them all. */
async function otherTeams(db: DbClient, s: Session, own: UserRow[], sh: ShiftRow): Promise<UserRow[]> {
  if (hasRole(s.user, 'admin')) return [];
  const mine = new Set([s.user.id, sh.user_id, ...own.map((u) => u.id)]);
  const { rows } = await db.query<{ user_id: string }>(`select distinct user_id from zt_shifts where org_id = $1 and user_id is not null and deleted_at is null and date between $2 and $3`, [s.org.id, addDays(sh.date, -60), addDays(sh.date, 60)]);
  const planned = new Set(rows.map((r) => r.user_id));
  return (await listUsers(db, s.org.id)).filter((u) => planned.has(u.id) && !mine.has(u.id) && u.role !== 'payroll' && recordsTime(u) && isEmployed(s.org, u, sh.date));
}
const leadName = (all: Array<Pick<UserRow, 'id' | 'name'>>, u: UserRow) => all.find((x) => x.id === u.manager_id)?.name ?? null;

/** Everybody the manager plans for, the most suitable first; with `others` also who could come from other teams. */
export async function findReplacement(db: DbClient, s: Session, id: string, others = false): Promise<Replacement> {
  const { sh, owner, department } = await plannedShift(db, s, id);
  const people = (await plannedPeople(db, s)).filter((u) => u.id !== sh.user_id && isEmployed(s.org, u, sh.date));
  const teams = await otherTeams(db, s, people, sh);
  const foreign = others ? teams : [];
  const at = await surroundings(db, s.org, [...people, ...foreign], sh, !!knownVersion(sh));
  const same = await alike(db, s.org.id, sh);
  const offers = (await offersOf(db, s.org.id, same)).filter((o) => stillOffered(o, sh));
  const departments = department || others ? await listDepartments(db, s.org.id) : [];
  // a shift that says nothing about what it needs is best taken by somebody who can do the same
  const all = owner && !sh.needs.length ? await listQualifications(db, s.org.id) : [];
  const held = all.length ? await heldBy(db, s.org.id, [owner!.id, ...[...people, ...foreign].map((u) => u.id)]) : {};
  const can = (id: string) => all.filter((q) => !lacking([q], held, id, [q.id], sh.date).length);
  const skills = owner ? can(owner.id) : [];
  const sharesOf = (id: string) => can(id).filter((q) => skills.includes(q)).map((q) => q.name);
  const candidates = people.map((u): Candidate => {
    const last = offers.filter((o) => o.user_id === u.id).at(-1);
    return { ...judge(s.org, u, sh, at), shares: sharesOf(u.id), otherDepartment: departments.find((d) => d.id === u.department_id && d.id !== department)?.name ?? null, hasEmail: !!u.email, phone: u.phone ?? null, self: u.id === s.user.id, offer: last ? (last.status as 'open' | 'declined') : null, fromWish: last?.status === 'open' && !!last.handover_id };
  });
  const everybody = foreign.length ? await listUsers(db, s.org.id) : [];
  const fromOthers = foreign
    .flatMap((u): Array<OtherCandidate & { at: number[] }> => {
      const j = judge(s.org, u, sh, at);
      const last = offers.filter((o) => o.user_id === u.id).at(-1);
      if (j.fit === 'no') return [];
      const shares = sharesOf(u.id);
      return [{ userId: u.id, name: u.name, fit: j.fit, shares, lead: leadName(everybody, u), department: departments.find((d) => d.id === u.department_id)?.name ?? null, hasEmail: !!u.email, offer: last ? (last.status as 'open' | 'declined') : null, at: [j.fit === 'ok' ? 0 : 1, -shares.length, j.wants ? 0 : 1, j.knowsPlace ? 0 : 1, j.weekMinutes - j.contractMinutes] }];
    })
    .sort((a, b) => a.at.map((x, i) => x - b.at[i]).find((x) => x !== 0) ?? byName(a, b))
    .map(({ at: _at, ...c }) => c);
  const rank = { ok: 0, ask: 1, no: 2 };
  const elsewhere = new Set(people.filter((u) => department && u.department_id !== department && !u.employment?.anyDepartment).map((u) => u.id));
  const free = (c: Candidate) => c.contractMinutes - c.weekMinutes;
  candidates.sort((a, b) => rank[a.fit] - rank[b.fit] || Number(elsewhere.has(a.userId)) - Number(elsewhere.has(b.userId)) || b.shares.length - a.shares.length || Number(b.wants) - Number(a.wants) || Number(a.worksAnyway) - Number(b.worksAnyway) || Number(b.knowsPlace) - Number(a.knowsPlace) || free(b) - free(a) || byName(a, b));
  const anybody = owner ? { ...owner, employment: { ...owner.employment, birthDate: null } } : { ...s.user, employment: {} };
  const problems = findings(s.org, anybody, [planEntry(sh, anybody.id, s.org.time_zone)], sh, []).map((v) => `${v.message} (${v.legalRef})`);
  const wish = await isOffered(db, sh);
  return { seen: seenAs(sh, wish), shift: { id: sh.id, same: same.length, date: sh.date, start: sh.start_time, end: sh.end_time, breakMinutes: sh.break_minutes, location: sh.location, project: (await projectNames(db, s.org.id, [sh.project_id])).get(sh.project_id ?? '') ?? null, note: sh.note, needs: at.qualifications.filter((q) => sh.needs.includes(q.id)).map((q) => q.name), skills: skills.map((q) => q.name), person: owner?.name ?? null, away: owner && (await awayText(db, s.org, owner, sh.date)), wish, known: !!knownVersion(sh), started: begins(sh, s.org) <= Date.now(), over: isOver(sh, s.org), problems }, candidates, teams: teams.length > 0, ...(others && { others: fromOthers }) };
}

/** The person who has the shift would like to give it away, and it is still the shift they meant. */
const isOffered = async (db: DbClient, sh: ShiftRow): Promise<boolean> =>
  (await db.query<{ offered: ShiftVersion }>(`select offered from zt_shift_handovers where shift_id = $1 and status = 'open'`, [sh.id])).rows.some((w) => sameTimes(w.offered, shiftVersion(sh)));
/** The same person at the same time: another note or place does not change that they would like to give it away. */
export const sameTimes = (a: ShiftVersion, b: ShiftVersion) => a.userId === b.userId && a.date === b.date && a.start === b.start && a.end === b.end;

async function awayText(db: DbClient, org: OrgRow, u: UserRow, date: string): Promise<string | null> {
  const off = offOn(await listOrgAbsences(db, org.id, date, date, 'approved'), u.id, date);
  if (off) return ABSENCE_LABELS[off.type] ?? off.type;
  return isEmployed(org, u, date) ? null : 'nicht mehr im Betrieb';
}

/** The plan employees know in the weeks this shift touches, for the mails about what changed. */
const knownPlan = (c: DbClient, org: OrgRow, sh: ShiftRow, people: string[]) => {
  const dates = [weekStart(sh.date), addDays(weekStart(sh.date), 6), sh.date, sh.published?.date ?? sh.date].sort();
  return listPublishedShifts(c, org.id, dates[0], dates[3], people);
};

/**
 * Whoever falls ill on a day with a shift is away for the hours of that shift, also when somebody else takes it. They
 * stay with the absence; without them the day would be free for people whose hours come from the roster.
 */
async function keepHours(c: DbClient, org: OrgRow, sh: ShiftRow): Promise<void> {
  const known = knownVersion(sh);
  if (!known) return;
  const off = offOn(await listOrgAbsences(c, org.id, known.date, known.date, 'approved'), known.userId, known.date);
  if (!off) return;
  const covered = [...(off.covered ?? []).filter((x) => x.shift !== sh.id), { shift: sh.id, date: known.date, minutes: shiftMinutes(known.start, known.end, known.breakMinutes) }];
  await c.query(`update zt_absences set covered = $2 where id = $1`, [off.id, JSON.stringify(covered)]);
}

/**
 * Gives a shift to somebody else and, when `tell`, makes it part of the plan they know. All people involved are locked
 * and the months are checked by the caller.
 */
export async function giveShift(c: DbClient, s: Session, actor: AuditActor, sh: ShiftRow, to: UserRow, tell: boolean, action: string): Promise<{ before: ShiftRow[]; after: ShiftRow[] }> {
  const people = real([sh.user_id, to.id, ...(sh.published ? [sh.published.userId] : [])]);
  const before = tell ? await knownPlan(c, s.org, sh, people) : [];
  await keepHours(c, s.org, sh);
  const { rows } = await c.query<ShiftRow>(`update zt_shifts set user_id = $3, status = $4, published = null, adopted_entry_id = null, department_id = $5, updated_at = now() where org_id = $1 and id = $2 returning *`, [s.org.id, sh.id, to.id, tell ? 'published' : 'draft', await departmentKept(c, s.org.id, sh, to.id)]);
  await audit(c, actor, s.org.id, action, 'shift', sh.id, sh, rows[0]);
  if (sh.user_id) await c.query(`update zt_shift_offers set status = 'withdrawn', answered_at = now() where shift_id = $1 and status = 'open'`, [sh.id]);
  else await passOn(c, s.org, sh, to.id);
  await c.query(`update zt_shift_handovers set status = 'done', answered_at = now() where shift_id = $1 and status = 'open'`, [sh.id]);
  return { before, after: tell ? await knownPlan(c, s.org, sh, people) : [] };
}

export interface Change {
  sh: ShiftRow;
  before: ShiftRow[];
  after: ShiftRow[];
}
/** Two people get each other's shift, both of which they know. One change per week, for the mails. */
export async function exchange(c: DbClient, s: Session, actor: AuditActor, give: ShiftRow, take: ShiftRow, giver: UserRow, taker: UserRow): Promise<Change[]> {
  const weeks = weekStart(give.date) === weekStart(take.date) ? [give] : [give, take];
  const plans = async () => Promise.all(weeks.map((sh) => knownPlan(c, s.org, sh, [giver.id, taker.id])));
  // in the order everybody locks them
  await c.query(`select 1 from zt_shifts where id = any($1::uuid[]) order by id for update`, [[give.id, take.id]]);
  const before = await plans();
  await giveShift(c, s, actor, give, taker, true, 'shift.swap');
  await giveShift(c, s, actor, take, giver, true, 'shift.swap');
  const after = await plans();
  return weeks.map((sh, i) => ({ sh, before: before[i], after: after[i] }));
}

/** Whether somebody can have `gets` when `gives` goes away; `byItself`: without anybody who plans having a look. */
export async function judgeSwap(c: DbClient, org: OrgRow, u: UserRow, gets: ShiftRow, gives: ShiftRow): Promise<{ fit: Candidate['fit']; reasons: string[]; byItself: boolean }> {
  const all = await surroundings(c, org, [u], gets, true);
  // what is given away no longer counts for the month
  const gone = gives.date.slice(0, 7) === gets.date.slice(0, 7) ? shiftMinutes(gives.start_time, gives.end_time, gives.break_minutes) : 0;
  const loads = new Map([...all.loads].map(([id, x]) => [id, { ...x, ahead: Math.max(0, x.ahead - gone) }]));
  const at = { ...all, loads, shifts: all.shifts.filter((x) => x.id !== gives.id), known: all.known.filter((x) => x.id !== gives.id) };
  const j = judge(org, u, gets, at);
  const net = (x: ShiftRow) => shiftMinutes(x.start_time, x.end_time, x.break_minutes);
  // no more hours in that week than before need no look at the contract
  const noMore = weekStart(gets.date) === weekStart(gives.date) && net(gets) <= net(gives);
  const byItself = j.fit === 'ok' && (noMore || fitsByItself(org, u, gets, at, j));
  const away = at.absences.some((a) => a.user_id === u.id && a.date_from <= addDays(weekStart(gets.date), 6) && a.date_to >= weekStart(gets.date));
  const why = j.weekMinutes > j.contractMinutes ? `kommt in dieser Woche auf ${fmtH(j.weekMinutes)}, vereinbart sind ${fmtH(j.contractMinutes)}` : away ? 'ist in dieser Woche auch abwesend' : 'kommt mit den Feiertagen dieser Woche über die vereinbarten Stunden';
  return { fit: j.fit, reasons: j.fit === 'ok' && !byItself ? [why] : j.reasons, byItself };
}

/** Mails the change to everybody it concerns; returns who could not be reached. */
export async function tellPlan(db: DbClient, s: Session, sh: ShiftRow, change: { before: ShiftRow[]; after: ShiftRow[] }): Promise<{ notSent: string[]; noAddress: string[] }> {
  const out = { notSent: [] as string[], noAddress: [] as string[] };
  await settleSwaps(db, s.org);
  const ids = Array.from(new Set([...change.before, ...change.after].map((x) => x.user_id)));
  if (!ids.length) return out;
  const { rows } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = any($2::uuid[]) and active and deleted_at is null`, [s.org.id, ids]);
  for (const u of rows) {
    const outcome = await mailPlan(db, s, u, [{ monday: weekStart(sh.date), before: ofPeople(change.before, [u]), after: ofPeople(change.after, [u]) }]);
    if (outcome !== 'ok' && outcome !== 'same') (outcome === 'no_address' ? out.noAddress : out.notSent).push(u.name);
  }
  return out;
}

/** Refuses what cannot be handed over any more; call it while the people are locked. */
async function assertOpen(c: DbClient, s: Session, sh: ShiftRow, to: string): Promise<void> {
  if (isOver(sh, s.org)) throw new ApiError(409, 'Die Schicht ist schon vorbei.');
  if (sh.adopted_entry_id) throw new ApiError(409, 'Die Schicht ist schon gebucht.');
  for (const [who, date] of [...(sh.user_id ? [[sh.user_id, sh.date]] : []), [to, sh.date], ...(sh.published ? [[sh.published.userId, sh.published.date]] : [])]) if ((await lockedMonths(c, s, who, date, date)).length) throw new ApiError(409, 'Der Monat ist schon abgeschlossen, die Schicht kann nicht mehr übergeben werden.');
}

export interface AssignResult {
  name: string;
  /** False: the shift was a draft and stays one until the week is published. */
  told: boolean;
  notSent: string[];
  noAddress: string[];
}

/** The manager gives the shift to somebody, e.g. after a call. When employees know the shift already, both sides hear at once. */
export async function assignShift(db: DbClient, s: Session, actor: AuditActor, id: string, userId: string, seen: string): Promise<AssignResult> {
  const { sh: found } = await plannedShift(db, s, id);
  if (!(await isAsSeen(db, found, seen))) throw new ApiError(409, CHANGED);
  if (found.user_id === userId) throw new ApiError(409, 'Diese Person ist schon eingeteilt.');
  const to = (await plannedPeople(db, s)).find((u) => u.id === userId && isEmployed(s.org, u, found.date));
  if (!to) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  const { sh, change, told } = await inTx(db, async (c) => {
    await lockAround(c, s.org.id, found, [userId]);
    const sh = await unchangedShift(c, s.org.id, found, seen);
    await assertOpen(c, s, sh, userId);
    const { fit, reasons } = judge(s.org, to, sh, await surroundings(c, s.org, [to], sh, !!knownVersion(sh)));
    if (fit === 'no') throw new ApiError(409, `${to.name} kann die Schicht nicht übernehmen: ${reasons.join('; ')}`);
    const told = !!knownVersion(sh);
    return { sh, told, change: await giveShift(c, s, actor, sh, to, told, 'shift.assign') };
  });
  return { name: to.name, told, ...(await tellPlan(db, s, sh, change)) };
}

export interface AskResult {
  asked: string[];
  /** Left out, with the reason. */
  left: string[];
}

/** Asks several people at once by mail and in the app; the first who agrees has the shift, the next one another of the same kind. */
export async function askForShift(db: DbClient, s: Session, actor: AuditActor, id: string, userIds: string[], seen: string): Promise<AskResult> {
  const { sh: found } = await plannedShift(db, s, id);
  if (!(await isAsSeen(db, found, seen))) throw new ApiError(409, CHANGED);
  const own = (await plannedPeople(db, s)).filter((u) => u.id !== found.user_id && isEmployed(s.org, u, found.date));
  const foreign = userIds.some((x) => !own.some((u) => u.id === x)) ? (await otherTeams(db, s, own, found)).filter((u) => userIds.includes(u.id)) : [];
  const people = [...own.filter((u) => userIds.includes(u.id)), ...foreign];
  const leads = foreign.length ? await listUsers(db, s.org.id) : [];
  if (people.length !== new Set(userIds).size) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  const left: string[] = [];
  const { sh, asked } = await inTx(db, async (c) => {
    await lockAround(c, s.org.id, found);
    const sh = await unchangedShift(c, s.org.id, found, seen);
    if (begins(sh, s.org) <= Date.now()) throw new ApiError(409, STARTED);
    const at = await surroundings(c, s.org, people, sh, true);
    const can = people.filter((u) => {
      const { fit, reasons } = judge(s.org, u, sh, at);
      const lead = foreign.includes(u) ? leadName(leads, u) : null;
      if (!u.email) left.push(`${u.name}: keine E-Mail-Adresse, bitte ${foreign.includes(u) ? `über ${lead ?? 'einen Admin'} fragen` : 'anrufen'}`);
      else if (fit === 'no') left.push(`${u.name}: ${foreign.includes(u) ? 'kann diese Schicht nicht übernehmen' : reasons.join('; ')}`);
      return u.email && fit !== 'no';
    });
    const asked = await offerTo(c, s, sh, can, null);
    if (asked.length) await audit(c, actor, s.org.id, 'shift.ask', 'shift', sh.id, null, { date: sh.date, users: asked.map((a) => a.u.id) });
    return { sh, asked };
  });
  const failed = await mailOffers(db, s.org, sh, asked);
  left.push(...failed.map((a) => `${a.u.name}: Die E-Mail konnte nicht gesendet werden, die Anfrage steht nur in der App`));
  return { asked: asked.filter((a) => !failed.includes(a)).map((a) => a.u.name), left };
}

type Asked = Array<{ u: UserRow; offer: string; /** they have the question already */ again: boolean }>;
/**
 * Puts the question to these people; whoever has it already gets no second one. `handover` is the wish it comes from;
 * null: whoever plans asks, and stands behind it from then on. Call it while the shift's person is locked.
 */
export async function offerTo(c: DbClient, s: Session, sh: ShiftRow, people: UserRow[], handover: string | null): Promise<Asked> {
  const open = (await offersOf(c, s.org.id, await alike(c, s.org.id, sh))).filter((o) => o.status === 'open');
  const stale = open.filter((o) => !stillOffered(o, sh)).map((o) => o.id);
  if (stale.length) await c.query(`update zt_shift_offers set status = 'withdrawn', answered_at = now() where id = any($1::uuid[])`, [stale]);
  const asked: Asked = [];
  for (const u of people) {
    const has = open.find((o) => o.user_id === u.id && !stale.includes(o.id));
    if (has && (handover || !has.handover_id)) continue;
    const { rows } = has
      ? await c.query<{ id: string }>(`update zt_shift_offers set handover_id = null, created_by = $2 where id = $1 returning id`, [has.id, s.user.id])
      : await c.query<{ id: string }>(`insert into zt_shift_offers (org_id, shift_id, user_id, offered, created_by, handover_id) values ($1,$2,$3,$4,$5,$6) returning id`, [s.org.id, sh.id, u.id, JSON.stringify(shiftVersion(sh)), s.user.id, handover]);
    asked.push({ u, offer: rows[0].id, again: !!has });
  }
  return asked;
}

/** Returns those the mail could not be sent to. */
export async function mailOffers(db: DbClient, org: OrgRow, sh: ShiftRow, asked: Asked): Promise<Asked> {
  const project = (await projectNames(db, org.id, [sh.project_id])).get(sh.project_id ?? '');
  const needed = (await alike(db, org.id, sh)).length;
  const failed: Asked = [];
  for (const a of asked.filter((x) => !x.again)) {
    const sent = await mailPerson(org, a.u, 'shift_offer', (t) => {
      const title = sh.user_id ? t('Kannst du einspringen?') : t('Kannst du diese Schicht übernehmen?');
      return {
        subject: `${title} ${fmtDate(sh.date, { weekday: true, year: false }, t)} ${sh.start_time}–${sh.end_time}`,
        title,
        text: [hello(a.u.name, t), title.replace(/^K/, 'k'), shiftText(sh, t, project), needed > 1 ? t('{n} Personen werden gebraucht. Wer zuerst zusagt, ist dabei. Du entscheidest frei, ein Nein ist in Ordnung.', { n: needed }) : t('Wer zuerst zusagt, bekommt die Schicht. Du entscheidest frei, ein Nein ist in Ordnung.'), t('Zusagen oder absagen: {link}', { link: `${env.appUrl}/app?schicht=${a.offer}` })].join('\n\n'),
      };
    });
    if (!sent.ok) failed.push(a);
  }
  return failed;
}

/**
 * Whether somebody can be asked, and can agree, without anybody who plans having a look: nothing speaks against it, they
 * have no day off in that week, and the week stays within their contract, public holidays counted as worked.
 */
export function fitsByItself(org: OrgRow, u: UserRow, sh: ShiftRow, at: Surroundings, j = judge(org, u, sh, at)): boolean {
  const monday = weekStart(sh.date);
  const sunday = addDays(monday, 6);
  if (j.fit !== 'ok' || at.absences.some((a) => a.user_id === u.id && a.date_from <= sunday && a.date_to >= monday)) return false;
  const rules = orgRules(org);
  const months = [...new Set([monday, sunday].map((d) => d.slice(0, 7)))];
  const entries = workOf(org, u, at);
  // a holiday only counts for what the roster leaves open of the contract
  const plannedMinutes: Record<string, number> = { [sh.date]: shiftMinutes(sh.start_time, sh.end_time, sh.break_minutes) };
  for (const e of entries) if (e.type === 'work') plannedMinutes[e.date] = (plannedMinutes[e.date] ?? 0) + netOf(e);
  const holidays = months
    .flatMap((ym) => evaluatePeriod({ userId: u.id, year: Number(ym.slice(0, 4)), month: Number(ym.slice(5, 7)), rules, employment: userEmployment(u, rules), entries, plannedMinutes, absences: [], balanceStartMinutes: 0, now: '2100-01-01T00:00:00Z' }).days)
    .reduce((sum, d) => sum + (d.date >= monday && d.date <= sunday ? d.creditMinutes : 0), 0);
  return j.weekMinutes + holidays <= j.contractMinutes;
}

export const shiftText = (x: ShiftRow | ShiftVersion, t: Translate = de, project = '') => {
  const v = 'user_id' in x ? shiftVersion(x) : x;
  return `${fmtDateLong(v.date, t)}, ${v.start}–${v.end}\n${t('Pause {time}', { time: t('{n} min', { n: v.breakMinutes }) })} · ${whereOf(v.location, project, (l) => placeText(l, t))}${v.note ? `\n${v.note}` : ''}`;
};

/** How these shifts read in a mail, each with the name of its project. */
export async function shiftTexts(db: DbClient, orgId: string, ...shifts: Array<ShiftRow | ShiftVersion>): Promise<(x: ShiftRow | ShiftVersion, t?: Translate) => string> {
  const of = (x: ShiftRow | ShiftVersion) => ('user_id' in x ? x.project_id : x.projectId) ?? null;
  const names = await projectNames(db, orgId, shifts.map(of));
  return (x, t = de) => shiftText(x, t, names.get(of(x) ?? ''));
}

export async function withdrawOffers(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<{ count: number; others: number }> {
  const { sh } = await plannedShift(db, s, id);
  return inTx(db, async (c) => {
    await lockAround(c, s.org.id, sh);
    const like = sh.user_id ? [] : await openLike(c, s.org.id, sh);
    const ids = sh.user_id ? [sh.id] : like.filter(await plansFor(c, s)).map((x) => x.id);
    const { rows } = await c.query(`update zt_shift_offers set status = 'withdrawn', answered_at = now() where org_id = $1 and shift_id = any($2::uuid[]) and status = 'open' returning id`, [s.org.id, ids]);
    if (rows.length) await audit(c, actor, s.org.id, 'shift.unask', 'shift', sh.id, null, { count: rows.length });
    // somebody else has asked for the same kind of shift, which only they plan
    const { rows: others } = await c.query(`select 1 from zt_shift_offers where shift_id = any($1::uuid[]) and status = 'open'`, [like.map((x) => x.id)]);
    return { count: rows.length, others: others.length };
  });
}

const taken = () => new ApiError(409, 'Diese Schicht ist schon vergeben oder wurde geändert.', { gone: true });

/** The person asked answers. Agreeing gives them the shift at once, unless somebody was quicker or it does not fit any more. */
export async function answerOffer(db: DbClient, s: Session, actor: AuditActor, id: string, yes: boolean): Promise<{ accepted: boolean }> {
  for (;;) {
    const answer = await tryAnswer(db, s, actor, id, yes);
    if (answer) return answer;
  }
}
/** Null when somebody else got this shift in the meantime and the question is now about another one of the same kind. */
async function tryAnswer(db: DbClient, s: Session, actor: AuditActor, id: string, yes: boolean): Promise<{ accepted: boolean } | null> {
  const load = async (c: DbClient) => (await c.query<OfferRow>(`select * from zt_shift_offers where org_id = $1 and id = $2 and user_id = $3`, [s.org.id, id, s.user.id])).rows[0];
  const offer = await load(db);
  if (!offer) throw new ApiError(404, 'Anfrage nicht gefunden.');
  const found = await anyShift(db, s.org.id, offer.shift_id);
  if (offer.status === 'accepted') return { accepted: true };
  if (!found || offer.status === 'withdrawn' || !stillOffered(offer, found)) {
    if ((await load(db))?.shift_id !== offer.shift_id) return null;
    throw taken();
  }
  const result = await inTx(db, async (c) => {
    await lockAround(c, s.org.id, found, [s.user.id]);
    const sh = await anyShift(c, s.org.id, found.id);
    const now = await load(c);
    if (now.shift_id !== found.id) return null;
    if (!sh || now.status === 'withdrawn' || !stillOffered(now, sh)) throw taken();
    if (begins(sh, s.org) <= Date.now()) throw new ApiError(409, 'Die Schicht hat schon begonnen.', { gone: true });
    if (!yes) {
      await c.query(`update zt_shift_offers set status = 'declined', answered_at = now() where id = $1 and status = 'open'`, [id]);
      const left = await waitingFor(c, s.org.id, sh);
      return { sh, asker: askerOf(now), change: null, rest: 0, waiting: 0, last: now.status === 'open' && !left.length };
    }
    if (now.status === 'declined') throw new ApiError(409, 'Du hast schon abgesagt. Wenn du doch kannst, melde dich bitte bei deiner Führungskraft.');
    await assertOpen(c, s, sh, s.user.id);
    // from the colleague's wish: nobody who plans has had a look, so it must fit as well as when it was asked
    if (now.handover_id && handoverOf(s.org) !== 'team') throw taken();
    const at = await surroundings(c, s.org, [s.user], sh, true);
    const j = judge(s.org, s.user, sh, at);
    if (!isEmployed(s.org, s.user, sh.date) || j.fit === 'no' || (now.handover_id && !fitsByItself(s.org, s.user, sh, at, j))) throw new ApiError(409, 'Du kannst diese Schicht nicht mehr übernehmen. Bitte melde dich bei deiner Führungskraft.');
    if (!(await c.query(`update zt_shift_offers set status = 'accepted', answered_at = now() where id = $1 and status = 'open' returning id`, [id])).rows.length) throw taken();
    const change = await giveShift(c, s, actor, sh, s.user, true, 'shift.offer_accept');
    const rest = sh.user_id ? 0 : (await openLike(c, s.org.id, sh)).length;
    return { sh, asker: askerOf(now), change, rest, waiting: rest ? (await waitingFor(c, s.org.id, sh)).length : 0, last: false };
  });
  if (!result) return null;
  if (result.change) await tellPlan(db, s, result.sh, result.change);
  if (result.change || result.last) {
    const askers = await askersOf(db, s, result.asker, result.sh);
    // whoever plans the person hears it as well, when somebody of another team has asked
    const to = [...new Set([...askers, ...(yes && result.asker && !(await plansPerson(db, s.org.id, result.asker, s.user.id)) ? (await managersOf(db, s.user)).map((l) => l.email) : [])])];
    const shown = await shiftTexts(db, s.org.id, result.sh);
    const link = `${env.appUrl}/admin/dienstplan?w=${weekStart(result.sh.date)}`;
    const text = yes ? `${s.user.name} übernimmt die Schicht:\n\n${shown(result.sh)}\n\nDer Dienstplan ist angepasst${result.rest ? `. ${restText(result.rest, result.waiting)}` : ', die anderen Anfragen sind beendet.'}\n${link}` : `Für diese Schicht haben alle Gefragten abgesagt:\n\n${shown(result.sh)}\n\nWeitere Personen fragen: ${link}&ersatz=${result.sh.id}`;
    for (const email of to) await mailTo(s.org, email, yes ? `${s.user.name} springt ein: ${fmtDate(result.sh.date, { weekday: true, year: false })}` : `Noch kein Ersatz: ${fmtDate(result.sh.date, { weekday: true, year: false })}`, yes ? 'Die Schicht ist besetzt' : 'Alle haben abgesagt', text, 'shift_offer_answer');
  }
  return { accepted: yes };
}

/** Who has not answered yet. */
const waitingFor = async (c: DbClient, orgId: string, sh: ShiftRow) => (await offersOf(c, orgId, await alike(c, orgId, sh))).filter((o) => o.status === 'open' && stillOffered(o, sh));
const restText = (rest: number, waiting: number) =>
  `Davon ${rest === 1 ? 'ist noch eine' : `sind noch ${rest}`} frei${!waiting ? ', und alle Gefragten haben geantwortet.' : waiting === 1 ? '. Eine gefragte Person hat noch nicht geantwortet und kann zusagen.' : `. ${waiting} gefragte Personen haben noch nicht geantwortet und können zusagen.`}`;

/** Whether this manager plans that person. */
async function plansPerson(db: DbClient, orgId: string, managerId: string, userId: string): Promise<boolean> {
  const m = await getUser(db, orgId, managerId);
  return !!m && (await visibleUsers(db, m, { includeInactive: true })).some((u) => u.id === userId);
}

/** Null for a wish: then it is for whoever plans, not for the person who gives the shift away. */
const askerOf = (o: OfferRow) => (o.handover_id ? null : o.created_by);
/** Who hears how it went: whoever asked. When they are away or the shift is no longer theirs to plan, also who decides now. */
async function askersOf(db: DbClient, s: Session, askedBy: string | null, sh: ShiftRow): Promise<string[]> {
  const [asker, owner] = [askedBy ? await getUser(db, s.org.id, askedBy) : null, sh.user_id ? await getUser(db, s.org.id, sh.user_id) : null];
  const plans = !!asker?.active && hasRole(asker, 'manager') && (!owner || (await visibleUsers(db, asker, { includeInactive: true })).some((u) => u.id === owner.id));
  const today = toISODate(new Date(), s.org.time_zone);
  const away = plans && (await listAbsences(db, s.org.id, asker!.id, today, today)).some((a) => a.status === 'approved' && !a.half_day);
  const others = plans && !away ? [] : await leadsOf(db, owner ?? { org_id: s.org.id, manager_id: null }, s.user.id);
  return [...new Set([...(plans && asker!.email ? [asker!.email] : []), ...others.map((o) => o.email)])];
}

export interface OfferView extends Omit<ShiftVersion, 'userId' | 'projectId'> {
  id: string;
  project: string | null;
  state: 'open' | 'accepted' | 'declined' | 'gone';
}

/** Shifts this person is asked to take; `opened` is the one from the mail and is shown even when it is taken by now. */
export async function offersFor(db: DbClient, s: Session, opened?: string): Promise<OfferView[]> {
  const { rows } = await db.query<OfferRow>(`select o.* from zt_shift_offers o where o.org_id = $1 and o.user_id = $2 and (o.status = 'open' or o.id::text = $3) order by o.offered->>'date', o.offered->>'start'`, [s.org.id, s.user.id, opened ?? '']);
  const projects = await projectNames(db, s.org.id, rows.map((o) => o.offered.projectId));
  const out: OfferView[] = [];
  for (const o of rows) {
    const sh = await anyShift(db, s.org.id, o.shift_id);
    const good = !!sh && stillOffered(o, sh) && begins(sh, s.org) > Date.now();
    const state = o.status === 'accepted' ? 'accepted' : !good || o.status === 'withdrawn' ? 'gone' : o.status;
    if (state !== 'open' && o.id !== opened) continue;
    const { date, start, end, breakMinutes, location, projectId, note } = o.offered;
    out.push({ id: o.id, state, date, start, end, breakMinutes, location, project: projects.get(projectId ?? '') ?? null, note });
  }
  return out;
}

/** How many people were asked for the shift as it is now, and how many of them said no. */
function askedAbout(x: ShiftRow, offers: OfferRow[], open: ShiftRow[]): { asked: number; declined: number } {
  const ids = x.user_id ? [x.id] : open.filter((y) => sameKind(y) === sameKind(x)).map((y) => y.id);
  const valid = offers.filter((o) => ids.includes(o.shift_id) && stillOffered(o, x));
  return { asked: new Set(valid.map((o) => o.user_id)).size, declined: valid.filter((o) => o.status === 'declined' && !valid.some((v) => v.user_id === o.user_id && v.status === 'open')).length };
}

export interface OpenShift {
  id: string;
  date: string;
  start: string;
  end: string;
  breakMinutes: number;
  location: EntryLocation;
  projectId: string | null;
  note: string | null;
  departmentId: string | null;
  /** The department of its place, else the one it is planned for. */
  countsFor: string | null;
  needs: string[];
  asked: number;
  declined: number;
}

/** The shifts of these days that nobody has yet, for the roster. */
export async function openShifts(db: DbClient, s: Session, from: string, to: string): Promise<OpenShift[]> {
  const rows = await listOpenShifts(db, s, from, to);
  const offers = await offersOf(db, s.org.id, rows.map((x) => x.id));
  const counts = worksFor(s.org, rows.length ? await listDepartments(db, s.org.id) : []);
  return rows.map((x) => ({ id: x.id, date: x.date, start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes, location: x.location, projectId: x.project_id, note: x.note, departmentId: x.department_id, countsFor: counts(x), needs: x.needs, ...askedAbout(x, offers, rows) }));
}

export interface UnfilledShift {
  id: string;
  date: string;
  start: string;
  end: string;
  location: EntryLocation;
  project: string | null;
  /** null: a shift nobody has yet */
  person: string | null;
  away: string | null;
  asked: number;
  declined: number;
}

/** Shifts of the next two weeks that nobody has, or whose person is away or has left, for the team page. */
export async function unfilledShifts(db: DbClient, s: Session): Promise<UnfilledShift[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const [from, to] = [addDays(today, -1), addDays(today, 14)];
  const people = await visibleUsers(db, s.user, { includeInactive: true });
  const shifts = ofPeople(await listShifts(db, s.org.id, from, to), people).filter((x) => !x.adopted_entry_id && !isOver(x, s.org));
  const absences = await listOrgAbsences(db, s.org.id, from, to, 'approved');
  const open = (await listOpenShifts(db, s, from, to)).filter((x) => !isOver(x, s.org));
  const offers = await offersOf(db, s.org.id, [...shifts, ...open].map((x) => x.id));
  const projects = await projectNames(db, s.org.id, [...shifts, ...open].map((x) => x.project_id));
  const all = [...shifts, ...open].sort((a, b) => (a.date + a.start_time < b.date + b.start_time ? -1 : 1));
  return all.flatMap((x) => {
    const u = people.find((p) => p.id === x.user_id);
    const off = u && offOn(absences, u.id, x.date);
    if (u && !off && isEmployed(s.org, u, x.date)) return [];
    return [{ id: x.id, date: x.date, start: x.start_time, end: x.end_time, location: x.location, project: projects.get(x.project_id ?? '') ?? null, person: u?.name ?? null, away: off ? (ABSENCE_LABELS[off.type] ?? off.type) : u ? 'nicht mehr im Betrieb' : null, ...askedAbout(x, offers, open) }];
  });
}

/** Shifts that nobody covers while this person is away. Those taken out or given away in the meantime need nobody any more. */
export const unfilledOf = async (db: DbClient, org: OrgRow, userId: string, from: string, to: string): Promise<ShiftRow[]> =>
  (await listShifts(db, org.id, from, to, userId)).filter((x) => knownVersion(x) && !x.adopted_entry_id && !isOver(x, org));

/** Somebody reports sick: whoever plans hears which shifts are left without anybody. `told` is false when no mail went out. */
export async function reportUnfilled(db: DbClient, s: Session, from: string, to: string): Promise<{ count: number; told: boolean }> {
  const open = await unfilledOf(db, s.org, s.user.id, from, to);
  if (!open.length) return { count: 0, told: true };
  const [first] = open;
  const list = open.slice(0, 10).map((x) => shiftLine(x)).join('\n') + (open.length > 10 ? `\nund ${open.length - 10} weitere` : '');
  const duties = await dutiesLeft(db, s, s.user, from, to);
  const text = `${s.user.name} ist von ${fmtDate(from)} bis ${fmtDate(to)} abwesend gemeldet.\n\nDiese Schichten sind damit unbesetzt:\n${list}\n\nErsatz finden: ${env.appUrl}/admin/dienstplan?w=${weekStart(first.date)}&ersatz=${first.id}${duties ? `\n\n${duties}` : ''}`;
  let told = false;
  for (const m of await managersOf(db, s.user)) told = (await mailTo(s.org, m.email, `Ersatz gesucht: ${s.user.name}, ${fmtDate(first.date, { weekday: true, year: false })}`, 'Schichten ohne Besetzung', text, 'shift_unfilled')) || told;
  return { count: open.length, told };
}

/** Tells the managers that somebody is away without a shift being open. The kind of absence stands in the app only. False when no mail went out. */
export async function reportAway(db: DbClient, s: Session, a: AbsenceRow): Promise<boolean> {
  const duties = a.half_day ? null : await dutiesLeft(db, s, s.user, a.date_from, a.date_to);
  const when = a.date_from === a.date_to ? `am ${fmtDate(a.date_from)}${partOfDay(a)}` : `von ${fmtDate(a.date_from)} bis ${fmtDate(a.date_to)}`;
  let told = false;
  for (const m of await managersOf(db, s.user)) told = (await mailTo(s.org, m.email, `Abwesend: ${s.user.name}, ${fmtDate(a.date_from, { weekday: true, year: false })}`, 'Abwesenheit gemeldet', `${s.user.name} ist ${when} abwesend gemeldet.\n\n${duties ? `${duties}\n\n` : ''}Details: ${env.appUrl}/admin/abwesenheiten?m=${a.date_from.slice(0, 7)}`, 'absence_reported')) || told;
  return told;
}
