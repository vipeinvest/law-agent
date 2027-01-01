import 'server-only';
import type { DbClient } from '@/db/client';
import { addDays, diffDays, isoWeekday, monthRange } from '@/domain/time';
import type { AbsenceType, Employment } from '@/domain/types';
import { countAbsenceDays, dailyTargetMinutes, expandAbsences } from '@/domain/workday';
import { agreedOn, contractOn, contractsBetween, weekDaysOf } from '@/domain/contract';
import { contractAt, spells } from '@/domain/stays';
import { afterEnd, entitlementOf, shareOfYear, workingYear } from '@/domain/vacation';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { ABSENCE_LABELS, fmtDate, fmtH } from './format';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { plannedByDay } from './period';
import { getUser, listAbsences, isFrozenStatus, toAbsence, type AbsenceRow } from './repo';
import { listPublishedShifts } from './repo-v2';
import type { PeriodTerms } from './snapshot';

/** `start`: days left on the morning of that day, this year's entitlement included. `correction`: days added or taken off. */
export interface VacationBooking {
  id: string;
  user_id: string;
  kind: 'start' | 'correction';
  date: string;
  days: number;
  note: string | null;
  /** What the correction was proposed for, see vacationSwitch and unpaidShare. Without days: looked at, nothing to change. */
  reason: 'workdays' | 'unpaid' | null;
  created_at: string;
}

export interface VacationYear {
  year: number;
  /** What was left of the year before; null when nobody has entered with how many days the account starts. */
  carryOver: number | null;
  /** The person came into the app in the middle of their employment this year, and nobody has entered what was open then: `left` says little. */
  unknown: boolean;
  /** The account starts in this year: its days replace carry-over and entitlement. */
  start: { date: string; days: number } | null;
  entitlement: number;
  corrections: number;
  /** All days of the year: start, or carry-over and entitlement, with the corrections. */
  available: number;
  /** Part of the entitlement that falls on the time after the last day of work: not in `left`. */
  after: number;
  /** Approved days up to and including today. */
  taken: number;
  /** Approved days after today. */
  ahead: number;
  /** Days of requests nobody has decided yet. */
  requested: number;
  /** What is left when all requests are approved; below zero when more was booked than there is. */
  left: number;
  /** Part of what is left that stems from the year before last or earlier (§ 4 Abs 5 UrlG). */
  old: number;
  /** Part of `old` that was old last year already: it may have lapsed, if the person had been reminded. */
  past: number;
  sickDays: number;
}

const round = (n: number) => Math.round(n * 100) / 100;

export async function listVacationBookings(db: DbClient, orgId: string, userIds: string[]): Promise<VacationBooking[]> {
  const { rows } = await db.query<VacationBooking>(
    `select id, user_id, kind, date, days::float8 as days, note, reason, created_at from zt_vacation_bookings where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null order by date, created_at`,
    [orgId, userIds],
  );
  return rows;
}

/** One start per day; a second one is refused so that nobody replaces a number without seeing it. */
export async function insertVacationBooking(db: DbClient, actor: AuditActor, orgId: string, b: { userId: string; kind: VacationBooking['kind']; date: string; days: number; note: string | null; reason?: VacationBooking['reason'] }): Promise<VacationBooking> {
  const { rows } = await db.query<VacationBooking>(
    `insert into zt_vacation_bookings (org_id, user_id, kind, date, days, note, created_by, reason) values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (user_id, date) where kind = 'start' and deleted_at is null do nothing
     returning id, user_id, kind, date, days::float8 as days, note, reason, created_at`,
    [orgId, b.userId, b.kind, b.date, b.days, b.note, actor.id, b.reason ?? null],
  );
  if (!rows[0]) throw new ApiError(409, `Für ${fmtDate(b.date)} ist schon ein Stand eingetragen. Entferne ihn zuerst.`);
  await audit(db, actor, orgId, 'vacation.create', 'vacation', rows[0].id, null, rows[0]);
  return rows[0];
}

/**
 * Where the account starts: as entered, or with nothing before for people who were in the app from their first day on.
 * For somebody who came back, what was entered for the time before says nothing any more.
 */
function accountStart(user: UserRow, emp: Employment, bookings: VacationBooking[], year: number): { date: string; days: number | null } | null {
  const hired = emp.startDate?.slice(0, 7);
  const entered = bookings.filter((b) => b.kind === 'start' && b.date <= `${year}-12-31` && b.date.slice(0, 7) >= (hired ?? '')).at(-1);
  if (entered) return { date: entered.date, days: entered.days };
  // also when the account was made later, as long as it records from the first day on
  const fromFirstDay = !!emp.startDate && !!emp.trackingStart && emp.trackingStart <= emp.startDate && emp.startDate >= addDays(user.created_at.slice(0, 10), -366);
  return hired && (hired >= user.created_at.slice(0, 7) || fromFirstDay) && Number(hired.slice(0, 4)) <= year ? { date: `${hired}-01`, days: null } : null;
}

type PeriodDays = { user_id: string; year: number; month: number; status: string; terms: PeriodTerms | null; days: Partial<Record<AbsenceType, number>> | null };

const byRoster = (e: Employment) => e.targetMode === 'plan' || !!e.earlier?.some((x) => x.targetMode === 'plan');
function groupBy<T extends { user_id: string }>(rows: T[]): (userId: string) => T[] {
  const map = new Map<string, T[]>();
  for (const r of rows) map.get(r.user_id)?.push(r) ?? map.set(r.user_id, [r]);
  return (id) => map.get(id) ?? [];
}

/**
 * Vacation up to a calendar year, for one or more people: every year since the account started, the asked one last.
 * Closed months count with the days that were approved. What is left of a year goes over to the next one; nothing
 * expires by itself. Without a start each year stands alone, and the asked one is the only one.
 */
async function accounts(db: DbClient, org: OrgRow, users: UserRow[], year: number, today: string): Promise<Map<string, VacationYear[]>> {
  const out = new Map<string, VacationYear[]>();
  if (!users.length) return out;
  const rules = orgRules(org);
  const ids = users.map((u) => u.id);
  const bookingsOf = groupBy(await listVacationBookings(db, org.id, ids));
  const starts = users.map((user) => {
    const emp = userEmployment(user, rules);
    const mine = bookingsOf(user.id).filter((b) => !emp.former || b.date.slice(0, 7) <= emp.endDate!.slice(0, 7)); // what came later belongs to the next job
    const start = accountStart(user, emp, mine, year);
    return { user, emp, mine, start, first: start ? Number(start.date.slice(0, 4)) : year };
  });
  const firstYear = Math.min(...starts.map((p) => p.first));
  // whole weeks, and an illness that began before New Year
  const [from, to] = [addDays(`${firstYear}-01-01`, -7), addDays(`${year}-12-31`, 7)];
  const [absences, periods] = await Promise.all([
    db.query<AbsenceRow>(`select * from zt_absences where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and status <> 'rejected' and date_from <= $4 and date_to >= $3 order by date_from`, [org.id, ids, from, to]),
    db.query<PeriodDays>(`select user_id, year, month, status, terms, snapshot->'summary'->'absenceDays' as days from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and year between $3 and $4`, [org.id, ids, firstYear, year]),
  ]);
  const [absencesOf, periodsOf] = [groupBy(absences.rows), groupBy(periods.rows)];
  const people = starts.map((p) => {
    const all = absencesOf(p.user.id).map(toAbsence);
    const stored = new Map(periodsOf(p.user.id).map((x) => [`${x.year}-${x.month}`, x]));
    const months = [];
    for (let y = p.first; y <= year; y++)
      for (let month = 1; month <= 12; month++) {
        const range = monthRange(y, month);
        const period = stored.get(`${y}-${month}`);
        const closed = period && isFrozenStatus(period.status as never) ? period.days : null;
        const inMonth = closed ? [] : all.filter((a) => a.dateFrom <= range.to && a.dateTo >= range.from);
        if (closed || inMonth.length) months.push({ y, range, closed, asks: inMonth.some((a) => a.status === 'requested'), terms: period?.terms ?? { rules, employment: p.emp } });
      }
    return { ...p, all, months };
  });
  // the plan only matters for people who work by it, and only for months that are still calculated
  const planned = people.flatMap((p) => p.months.filter((m) => !m.closed && byRoster(m.terms.employment)).map((m) => ({ id: p.user.id, ...m.range })));
  const shiftsOf = groupBy(planned.length ? await listPublishedShifts(db, org.id, addDays(planned.map((m) => m.from).sort()[0], -7), addDays(planned.map((m) => m.to).sort().at(-1)!, 7), [...new Set(planned.map((m) => m.id))]) : []);

  for (const { user, emp, mine, start, first, all, months } of people) {
    const plannedMinutes = plannedByDay(shiftsOf(user.id), absencesOf(user.id));
    const years: VacationYear[] = [];
    for (let y = first; y <= year; y++) {
      const used = { taken: 0, ahead: 0, requested: 0, sickDays: 0 };
      for (const { range, closed, asks, terms } of months.filter((m) => m.y === y)) {
        if (emp.former && range.from > emp.endDate!) continue; // of the time after it
        const counts = !start || range.from >= start.date; // days before the start are part of its number
        if (closed) {
          if (counts) used.taken += closed.vacation ?? 0;
          used.sickDays += closed.sick ?? 0;
          continue;
        }
        const count = (a: string, b: string, includeRequested = false) => countAbsenceDays({ ...terms, absences: all, plannedMinutes, from: a, to: b, includeRequested });
        const whole = count(range.from, range.to);
        const past = today < range.from ? null : today >= range.to ? whole : count(range.from, today);
        used.sickDays += past?.sick ?? 0;
        if (!counts) continue;
        used.taken += past?.vacation ?? 0;
        used.ahead += whole.vacation - (past?.vacation ?? 0);
        if (asks) used.requested += count(range.from, range.to, true).vacation - whole.vacation;
      }
      const before = years.at(-1);
      const opening = !before && start?.days != null ? { date: start.date, days: start.days } : null;
      const entitlement = entitlementOf(emp, y, rules);
      const carryOver: number | null = !start || opening ? null : (before?.left ?? 0);
      const corrections = round(mine.filter((b) => b.kind === 'correction' && b.date.startsWith(`${y}-`) && (!start || b.date >= start.date)).reduce((s, b) => s + b.days, 0));
      const available = round((opening ? opening.days : (carryOver ?? 0) + entitlement) + corrections);
      const after = afterEnd(emp, y, entitlement, rules, opening?.days);
      const spent = used.taken + used.ahead + used.requested;
      // what was there at the start of the year beyond all that last year brought; a start only says so when it is more than two years' worth
      const lastYear = before?.entitlement ?? entitlementOf(emp, y - 1, rules);
      const older = before ? before.left - lastYear - Math.max(0, before.corrections) : opening && lastYear ? opening.days - entitlement - lastYear : 0;
      const leaves = !!emp.endDate && emp.endDate <= `${y}-12-31`;
      const stillThere = (days: number) => (leaves ? 0 : round(Math.max(0, days - spent + Math.min(0, corrections))));
      years.push({
        year: y,
        carryOver,
        unknown: !start && Number(user.created_at.slice(0, 4)) >= y - 1,
        start: opening,
        entitlement,
        corrections,
        available,
        after,
        ...used,
        left: round(available - after - spent),
        // the oldest days are used first; when somebody leaves, open days are paid out
        old: stillThere(older),
        past: stillThere(before?.old ?? 0),
      });
    }
    out.set(user.id, years);
  }
  return out;
}

/** Vacation of a calendar year as every page shows it. */
export async function vacationYears(db: DbClient, org: OrgRow, users: UserRow[], year: number, today: string): Promise<Map<string, VacationYear>> {
  return new Map([...(await accounts(db, org, users, year, today))].map(([id, years]) => [id, years.at(-1)!]));
}
export async function vacationYear(db: DbClient, org: OrgRow, user: UserRow, year: number, today: string): Promise<VacationYear> {
  return (await vacationYears(db, org, [user], year, today)).get(user.id)!;
}

/** The account year by year, newest first: up to next year or the last day of work, at most six years. */
export async function vacationTable(db: DbClient, org: OrgRow, user: UserRow, today: string): Promise<VacationYear[]> {
  const end = userEmployment(user, orgRules(org)).endDate;
  const last = Math.min(Number(today.slice(0, 4)) + 1, end ? Number(end.slice(0, 4)) : Infinity);
  const out: VacationYear[] = [];
  while (out.length < 6) {
    const next = out.length ? out.at(-1)!.year - 1 : last;
    // an earlier start has its own years, up to the one before the next start
    const years = (await accounts(db, org, [user], next, today)).get(user.id)!;
    const known = years[0].carryOver !== null || !!years[0].start;
    if (!known && next < Math.min(last, Number(today.slice(0, 4)))) break;
    out.push(...years.reverse());
  }
  return out.slice(0, 6);
}

export interface VacationSwitch {
  /** First day with another number of working days a week. */
  from: string;
  before: number;
  after: number;
  /** Days open on the evening before, requests taken off. */
  open: number;
  /** What they have to change by, so that the same weeks stay open. */
  days: number;
}

/** How long after New Year something of the year before is still proposed. */
const LOOK_BACK_DAYS = 60;
const proposedFrom = (today: string) => [`${today.slice(0, 4)}-01-01`, addDays(today, -LOOK_BACK_DAYS)].sort()[0];

/** A proposal is settled by its own booking, or by a correction somebody entered by hand for the same day. */
const settled = (booked: VacationBooking[], reason: NonNullable<VacationBooking['reason']>, date: string) => booked.some((b) => b.kind === 'correction' && b.date === date && (b.reason === reason || !b.reason));
/** An account that starts on a later day has everything before it in its number. */
const startsLater = (booked: VacationBooking[], date: string, today: string) => booked.some((b) => b.kind === 'start' && b.date >= date && b.date <= today);

/** The days by which the number of working days a week changed this year, or shortly before New Year. */
export function workdaySwitches(emp: Employment, today: string): Array<{ from: string; before: number; after: number }> {
  return contractsBetween(emp, addDays(proposedFrom(today), -1), today)
    .slice(1)
    .map(({ from, contract }) => ({ from, before: weekDaysOf(agreedOn(emp, addDays(from, -1))), after: weekDaysOf(contract) }))
    .filter((x) => x.before && x.after && x.before !== x.after && !(emp.startDate && x.from <= emp.startDate) && !(emp.endDate && x.from > emp.endDate));
}

/**
 * Vacation is counted in working days, so open days are worth something else once somebody works on more or fewer days a
 * week. The first such change that nobody has settled; null where nobody knows what was open.
 */
export async function vacationSwitch(db: DbClient, org: OrgRow, user: UserRow, today: string): Promise<VacationSwitch | null> {
  const rules = orgRules(org);
  const emp = userEmployment(user, rules);
  const found = workdaySwitches(emp, today);
  if (!found.length) return null;
  const booked = await listVacationBookings(db, org.id, [user.id]);
  const change = found.find((x) => !settled(booked, 'workdays', x.from) && !startsLater(booked, x.from, today));
  if (!change) return null;
  const year = Number(change.from.slice(0, 4));
  const account = await vacationYear(db, org, user, year, today);
  if (account.unknown || (!account.start && account.carryOver === null)) return null;
  const begin = account.start?.date ?? `${year}-01-01`;
  let open = account.carryOver ?? 0;
  if (change.from > `${year}-01-01`) {
    const last = addDays(change.from, -1);
    const week = [addDays(begin, -7), addDays(last, 7)] as const;
    const [absences, shifts] = await Promise.all([listAbsences(db, org.id, user.id, ...week), byRoster(emp) ? listPublishedShifts(db, org.id, ...week, user.id) : []]);
    const used = countAbsenceDays({ rules, employment: emp, absences: absences.map(toAbsence), plannedMinutes: plannedByDay(shifts, absences), from: begin, to: last, includeRequested: true }).vacation;
    const later = booked.filter((b) => b.kind === 'correction' && b.date >= change.from && b.date.startsWith(`${year}-`)).reduce((n, b) => n + b.days, 0);
    open = round(account.available - account.after - later - used);
  }
  const days = round(open * (change.after / change.before - 1));
  return open > 0 && days ? { ...change, open, days } : null;
}

/** Shorter times off without pay change nothing about the vacation. */
const LONG_UNPAID = 30;

/**
 * The first long time off without pay that nobody has settled, and what the entitlement of its year would be shorter by:
 * parental and educational leave take their share by calendar days (§ 15f Abs 2 MSchG), other unpaid leave only where
 * that was agreed. So it is a proposal and nothing more.
 */
export async function unpaidShare(db: DbClient, org: OrgRow, user: UserRow, today: string): Promise<{ from: string; to: string; days: number } | null> {
  const emp = userEmployment(user, orgRules(org));
  const years = [...new Set([proposedFrom(today), today].map((d) => Number(d.slice(0, 4))))];
  const all = (await listAbsences(db, org.id, user.id, `${years[0]}-01-01`, `${years.at(-1)}-12-31`)).filter((a) => a.type === 'unpaid' && a.status === 'approved' && !a.half_day && diffDays(a.date_from, a.date_to) + 1 >= LONG_UNPAID);
  if (!all.length) return null;
  const booked = await listVacationBookings(db, org.id, [user.id]);
  for (const year of years) {
    const pieces = all
      .map((a) => ({ from: [a.date_from, `${year}-01-01`, emp.startDate ?? ''].sort().at(-1)!, to: [a.date_to, `${year}-12-31`, emp.endDate ?? a.date_to].sort()[0] }))
      .filter((p) => p.from <= p.to && !settled(booked, 'unpaid', p.from) && !booked.some((b) => b.kind === 'start' && b.date > p.from && b.date <= today));
    if (!pieces.length) continue;
    const account = await vacationYear(db, org, user, year, today);
    if (account.unknown || (!account.start && account.carryOver === null)) continue;
    for (const p of pieces) {
      const days = -Math.min(account.entitlement, shareOfYear(emp, year, p.from, p.to));
      if (days) return { ...p, days };
    }
  }
  return null;
}

export interface CareLeave {
  /** Working year, which begins on the day somebody was hired. */
  from: string;
  to: string;
  /** Days taken, planned and asked for in it. */
  days: number;
  /** Working days of one week: what everybody may take in a working year (§ 16 Abs 1 UrlG). */
  week: number;
}

/** Care leave in the working year of that day. A second week is only for a sick child under twelve, which nobody records here. */
export async function careLeave(db: DbClient, org: OrgRow, user: UserRow, day: string): Promise<CareLeave> {
  const rules = orgRules(org);
  const employment = contractAt(userEmployment(user, rules), day);
  const { from, to } = workingYear(employment, day);
  const week = [addDays(from, -7), addDays(to, 7)] as const;
  const absences = await listAbsences(db, org.id, user.id, ...week);
  const mine = absences.some((a) => a.type === 'care_leave' && a.status !== 'rejected');
  const shifts = mine && byRoster(employment) ? await listPublishedShifts(db, org.id, ...week, user.id) : [];
  const days = mine ? countAbsenceDays({ rules, employment, absences: absences.map(toAbsence), plannedMinutes: plannedByDay(shifts, absences), from, to, includeRequested: true }).care_leave : 0;
  return { from, to, days: round(days), week: weekDaysOf(agreedOn(employment, day)) };
}

/** Working days that one absence takes, as if it were approved. */
export async function absenceLength(db: DbClient, org: OrgRow, user: UserRow, row: AbsenceRow): Promise<number> {
  const rules = orgRules(org);
  const week = [addDays(row.date_from, -6), addDays(row.date_to, 6)] as const;
  const [shifts, absences] = await Promise.all([listPublishedShifts(db, org.id, ...week, user.id), listAbsences(db, org.id, user.id, ...week)]);
  const plannedMinutes = plannedByDay(shifts, absences);
  return round(spells(userEmployment(user, rules)).reduce((n, employment) => n + countAbsenceDays({ rules, employment, absences: [{ ...toAbsence(row), status: 'approved' }], plannedMinutes, from: row.date_from, to: row.date_to })[row.type], 0));
}

/** Hours of a day by shift or contract; on a day without work those of an average one. */
async function dayLength(db: DbClient, org: OrgRow, userId: string, date: string): Promise<{ minutes: number; works: boolean }> {
  const user = await getUser(db, org.id, userId);
  const contract = contractOn(contractAt(userEmployment(user!, orgRules(org)), date), date);
  const planned = byRoster(contract) ? plannedByDay(await listPublishedShifts(db, org.id, date, date, userId), await listAbsences(db, org.id, userId, date, date))[date] : 0;
  const minutes = planned || dailyTargetMinutes(contract, isoWeekday(date));
  return { minutes: minutes || Math.max(1, contract.weeklyMinutes / Math.max(1, contract.workDays.length)), works: minutes > 0 };
}

/**
 * A day can be taken off once, in two different halves, or some hours at a time as long as they fit into it. Sick leave may be reported whatever is planned; the
 * calculation decides which of the two counts (see workday.ts). The same goes for a request that is decided after
 * the person fell ill.
 */
export async function assertNoOverlap(db: DbClient, org: OrgRow, a: { id?: string; userId: string; dateFrom: string; dateTo: string; type: AbsenceType; halfDay: boolean; minutes?: number | null }, mayRemove = true): Promise<void> {
  const others = (await listAbsences(db, org.id, a.userId, a.dateFrom, a.dateTo)).filter((r) => r.id !== a.id && r.status !== 'rejected' && !(a.type === 'sick' && r.type !== 'sick') && !(a.id && a.type !== 'sick' && r.type === 'sick'));
  const days = expandAbsences(others.map(toAbsence), true, a.dateFrom, a.dateTo);
  const own = { portion: a.halfDay ? 0.5 : 1, minutes: a.minutes };
  // hours only ever take one day, and need to know how long it is
  const day = a.dateFrom === a.dateTo && (a.minutes || days.get(a.dateFrom)?.some((x) => x.minutes)) ? await dayLength(db, org, a.userId, a.dateFrom) : null;
  if (a.minutes && !a.id && day?.works && a.minutes > day.minutes) throw new ApiError(400, `Der ${fmtDate(a.dateFrom)} hat nur ${fmtH(day.minutes)}. Bitte den ganzen Tag eintragen.`);
  for (let d = a.dateFrom; d <= a.dateTo; d = addDays(d, 1)) {
    const before = days.get(d);
    const part = (x: { portion: number; minutes?: number | null }) => (x.minutes && day ? x.minutes / day.minutes : x.portion);
    if (!before || [...before, own].reduce((s, x) => s + part(x), 0) <= 1.0001) continue;
    const other = others.find((r) => r.date_from <= d && r.date_to >= d)!;
    const remove = other.status === 'requested' || mayRemove ? 'entferne zuerst den vorhandenen Eintrag' : 'bitte deine Führungskraft, den vorhandenen Eintrag zu entfernen';
    const way = a.type === 'sick' && other.type === 'sick' ? `Bei einer Verlängerung trage nur die zusätzlichen Tage ein, oder ${remove}.` : `Bitte wähle andere Tage oder ${remove}.`;
    throw new ApiError(409, `Am ${fmtDate(d)} ist bereits ${ABSENCE_LABELS[other.type]} ${other.status === 'approved' ? 'eingetragen' : 'beantragt'}. ${way}`);
  }
}
