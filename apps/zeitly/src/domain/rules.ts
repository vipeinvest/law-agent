/**
 * AZG/ARG rules engine – pure, deterministic, unit-tested.
 *
 * Rechtsgrundlagen (Österreich, Stand nach bestem Wissen; Grenzwerte sind in OrgRules konfigurierbar):
 *  - AZG § 3  Normalarbeitszeit 8 h / 40 h (KV oft 38,5 h)
 *  - AZG § 4b Gleitzeit: Normalarbeitszeit bis 10 h (12 h unter Voraussetzungen)
 *  - AZG § 9  Höchstgrenzen 12 h / 60 h, Ø 48 h in 17 Wochen
 *  - AZG § 10 Überstundenzuschlag 50 % (KV: höhere Zuschläge Nacht/Sonn-/Feiertag)
 *  - AZG § 11 Ruhepause 30 min bei > 6 h
 *  - AZG § 12 tägliche Ruhezeit 11 h
 *  - AZG § 19d Teilzeit: Mehrarbeit (25 % Zuschlag, Ausnahmen)
 *  - AZG § 20b Reisezeit
 *  - AZG § 26 Aufzeichnungspflicht (Abs 3: nur Dauer bei weitgehend selbstbestimmter Arbeitszeit/Telearbeit; Abs 5: Pausen bei fixer Vereinbarung)
 *  - ARG §§ 3, 4, 7 Wochenend-/Wochenruhe 36 h, Feiertagsruhe
 *  - KJBG §§ 11–19 strengere Grenzen unter 18 (youth.ts)
 */
import { agreedDay, bookedMinutes, overtimeRulesFor, paysHoliday, settle, sizeOf, type AccountBooking, type OvertimeDecision, type OvertimePart } from './settlement';
import { hasDifference, isTravel } from './types';
import type {
  Absence,
  AbsenceType,
  DayResult,
  Employment,
  EntryLocation,
  ISODate,
  ISOInstant,
  OrgRules,
  PeriodSummary,
  TimeEntry,
  Violation,
  WeekResult,
} from './types';
import type { ExtraWeek } from './extra-hours';
import { workedWithin } from './breaks';
import { averagingEnd, averagingWeek } from './averaging';
import { flexLimits, missesCore, outsideFrame } from './flex';
import { isForAdults, isYouth, youthFindings, youthRestMinutes } from './youth';
import { agreedOn, contractOn, contractsBetween } from './contract';
import { inOtherJob } from './stays';
import { holidayMap, yearsInRange, type Holiday } from './holidays';
import { ABSENCE_TYPES, absencesOf, balanceOf, dailyTargetMinutes, expandAbsences, isEmployed, workdayOf } from './workday';
import { longestPause } from './pauses';
import { byFarmLaw, rulesOn } from './farm';
import { breakNeeded, DRIVER_REST_MINUTES, fullRest, isDriver, REST_PART_MINUTES, SHORT_RESTS, SHORT_WEEKLY_REST_MINUTES } from './driver';
import { openRests, SPLIT_BREAK_MINUTES, SPLIT_REST_MINUTES, type Rest } from './split-rest';
import { workedFreeSaturdays } from './free-saturday';
import { freeTimes, hasWeeklyRest, longestFree, workBefore } from './weekly-rest';
import {
  addDays,
  compareISODate,
  eachDay,
  formatMinutes,
  isoWeekKey,
  isoWeekday,
  localDateTimeToInstant,
  minutesBetween,
  monthRange,
  nightOverlapMinutes,
  roundMinutes,
  toISODate,
  weekStart,
  zonedParts,
} from './time';

export interface EvaluateInput {
  userId: string;
  year: number;
  month: number;
  rules: OrgRules;
  employment: Employment;
  /**
   * Entries of the month plus surrounding days (≥ 7 days before, 7 after) for rest-period and week checks. The average
   * over 17 weeks is only reported when the entries go back that far.
   */
  entries: TimeEntry[];
  absences: Absence[];
  balanceStartMinutes: number;
  customHolidays?: Holiday[];
  /** Reference instant for open-entry checks (default: now). */
  now?: ISOInstant;
  /** Include not-yet-approved absences in the calculation (default false). */
  includeRequestedAbsences?: boolean;
  /** Veröffentlichte Dienstplan-Minuten je Datum; bei employment.targetMode 'plan' wird daraus das Tagessoll. */
  plannedMinutes?: Record<ISODate, number>;
  /** Also return the weeks behind the extra hours, see extra-hours.ts; not part of what is stored of a month. */
  extraWeeks?: boolean;
  /**
   * Public holidays of the first week that lie in the month before: the minutes it pays for work on them, by its own
   * contract. Extra hours of a week across both months count what that month does not pay.
   */
  holidayPayBefore?: Record<ISODate, number>;
  /** What was decided about the overtime of this month, and changes of the time account by hand. */
  decision?: OvertimeDecision | null;
  bookings?: AccountBooking[];
}


export const countsAsWork = (e: Pick<TimeEntry, 'type'>, rules: OrgRules): boolean => e.type === 'work' || (isTravel(e.type) && rules.travelCountsAsWork);

/** Net minutes of a single entry according to record mode (rounding applied). */
export function entryNetMinutes(e: TimeEntry, rules: OrgRules): number {
  let gross: number;
  if (e.startAt && e.endAt) {
    gross = Math.max(0, minutesBetween(e.startAt, e.endAt) - Math.max(0, e.breakMinutes || 0));
  } else if (e.durationMinutes != null) {
    gross = Math.max(0, e.durationMinutes);
  } else {
    return 0;
  }
  return roundMinutes(gross, rules.roundingMinutes);
}

/** An interruption up to this length belongs to the shift, also when it lies at midnight. */
const SHIFT_GAP_MINUTES = 60;

interface Shift {
  /** The day on which it began. */
  date: ISODate;
  /** Missing when only durations were recorded. */
  start: ISOInstant | null;
  end: ISOInstant | null;
  workedMinutes: number;
  /** Recorded breaks and the time between the bookings. */
  pauseMinutes: number;
  /** Its bookings that count as work, in order of time. */
  bookings: TimeEntry[];
  /** All of its bookings, also travel that does not count as work. */
  all: TimeEntry[];
}

/** A shift, or a part of it, with the rest before and after it. */
type Leg = Pick<Shift, 'date' | 'all'> & { start: ISOInstant; end: ISOInstant };
/** For drivers nine hours without work are a rest, also within one day; for the hours of the day it stays one shift. */
function legsOf(shift: Leg): Leg[] {
  const legs: Leg[] = [];
  for (const e of shift.all) {
    const last = legs[legs.length - 1];
    if (!e.startAt || !e.endAt) continue;
    if (!last || minutesBetween(last.end, e.startAt) >= DRIVER_REST_MINUTES) legs.push({ date: e.date, start: e.startAt, end: e.endAt, all: [e] });
    else {
      last.all.push(e);
      if (e.endAt > last.end) last.end = e.endAt;
    }
  }
  return legs;
}

/**
 * Limits, breaks and rest are about shifts, not calendar days: a booking that goes on where the one before ended
 * (clocked in two parts around midnight) counts for the day on which the shift began, and after a full daily rest a new
 * shift begins, also on the same day. On-call time is not part of a shift.
 */
function groupShifts(entries: TimeEntry[], rules: OrgRules, countsAsWork: (e: TimeEntry) => boolean, rest = rules.minDailyRestMinutes) {
  const timed = entries.filter((e) => e.startAt && e.endAt && e.type !== 'oncall').sort((a, b) => a.startAt!.localeCompare(b.startAt!));
  const shifts: Array<Shift & { start: ISOInstant; end: ISOInstant }> = [];
  const byDay = new Map<ISODate, Shift[]>();
  const add = <T extends Shift>(s: T) => {
    byDay.set(s.date, [...(byDay.get(s.date) ?? []), s]);
    return s;
  };
  const overlaps = new Map<ISODate, Violation[]>();
  /** Time between two bookings of the same shift, by the day of the later one. */
  const gaps = new Map<ISODate, number>();
  let current = null as (typeof shifts)[number] | null;
  let latest = null as TimeEntry | null; // the booking that ends last so far
  for (const e of timed) {
    const gap = latest ? minutesBetween(latest.endAt!, e.startAt!) : 0;
    // a clock keeps the seconds, a time typed in does not: less than a minute is no overlap that anybody could see
    if (latest && new Date(latest.endAt!).getTime() - new Date(e.startAt!).getTime() >= 60_000) {
      overlaps.set(e.date, [...(overlaps.get(e.date) ?? []), v('ENTRY_OVERLAP', 'error', e.date, 'Zwei Buchungen überschneiden sich.', 'AZG § 26 Abs 1', { entryIds: [latest.id, e.id] })]);
    }
    if (!current || (gap > SHIFT_GAP_MINUTES && (e.date !== current.date || gap >= rest))) {
      current = add({ date: e.date, start: e.startAt!, end: e.endAt!, workedMinutes: 0, pauseMinutes: 0, bookings: [], all: [] });
      shifts.push(current);
    } else if (gap > 0) {
      current.pauseMinutes += gap;
      if (gap <= 240) gaps.set(e.date, (gaps.get(e.date) ?? 0) + gap); // more than that is a split shift, not a break
    }
    current.all.push(e);
    if (countsAsWork(e)) {
      current.workedMinutes += entryNetMinutes(e, rules);
      current.bookings.push(e);
    }
    current.pauseMinutes += Math.max(0, e.breakMinutes || 0);
    if (e.endAt! > current.end) current.end = e.endAt!;
    if (!latest || e.endAt! > latest.endAt!) latest = e;
  }
  for (const e of entries) {
    if ((e.startAt && e.endAt) || !countsAsWork(e)) continue;
    const s = byDay.get(e.date)?.[0] ?? add({ date: e.date, start: null, end: null, workedMinutes: 0, pauseMinutes: 0, bookings: [], all: [] });
    s.workedMinutes += entryNetMinutes(e, rules);
    s.bookings.unshift(e); // no time of day known, so the end of the shift is taken from the others
    s.all.unshift(e);
    s.pauseMinutes += Math.max(0, e.breakMinutes || 0);
  }
  return { timed, shifts, byDay, overlaps, gaps };
}

/** Minutes of a shift on the way without driving. */
const rideMinutesOf = (s: Shift, rules: OrgRules): number => s.bookings.reduce((n, e) => n + (e.type === 'ride' ? entryNetMinutes(e, rules) : 0), 0);

/** One duty with call-outs in it is no longer than a day and the hour of the clock change. */
const DUTY_MINUTES = 25 * 60;

/**
 * Which work was a call-out: it began while the person was on call, or right when a part of it ended that goes on after
 * the work. On-call days one after the other are one stretch. On a day with a shift in the roster and no work outside
 * the on-call time, the longest bookings are that shift. Work that goes on longer after the end of the on-call time than
 * it lasted in it is the regular day that began early.
 */
function callOuts(entries: TimeEntry[], planned: Record<ISODate, number> | undefined): (e: TimeEntry) => boolean {
  const timed = entries.filter((e) => e.startAt && e.endAt).sort((a, b) => a.startAt!.localeCompare(b.startAt!));
  const work = timed.filter((e) => e.type !== 'oncall');
  const stretches: Array<{ since: ISOInstant; from: ISOInstant; to: ISOInstant }> = [];
  for (const o of timed.filter((e) => e.type === 'oncall')) {
    const [last, from, to] = [stretches.at(-1), o.startAt!, o.endAt!];
    let reach = last?.to ?? '';
    for (const e of last ? work : []) if (e.startAt! <= reach && e.endAt! > reach) reach = e.endAt!;
    if (last && from <= last.to) [last.since, last.to] = [from, to > last.to ? to : last.to];
    else if (last && from <= reach && minutesBetween(last.since, to) <= DUTY_MINUTES) last.to = to;
    else stretches.push({ since: from, from, to });
  }
  const out = new Set(work.filter((e) => stretches.some((x) => x.from <= e.startAt! && e.startAt! < x.to && (e.endAt! <= x.to || minutesBetween(x.to, e.endAt!) <= minutesBetween(e.startAt!, x.to)))));
  const outside = new Set(work.filter((e) => !out.has(e)).map((e) => e.date));
  const left = new Map<ISODate, number>();
  const length = (e: TimeEntry) => minutesBetween(e.startAt!, e.endAt!);
  for (const e of [...out].filter((x) => planned?.[x.date] && !outside.has(x.date)).sort((a, b) => length(b) - length(a))) {
    const shift = left.get(e.date) ?? planned![e.date];
    if (shift > length(e) / 2) out.delete(e);
    left.set(e.date, shift - length(e));
  }
  return (e) => out.has(e);
}

/** So many days after a month show whether its short rests were made up for. */
export const MAKE_UP_WINDOW_DAYS = 35;

/** So long one part of the daily rest has to be when somebody on call is called out. */
const CALL_OUT_REST_MINUTES = 480;

/**
 * A rest between `end` and `start` that is short because of work during on-call time: the longest part of the whole rest
 * around it, from the end of the regular work to its next start. 0 when neither side was such a call-out, or when the
 * regular work itself leaves less than the daily rest.
 */
function restAroundCallOut(entries: TimeEntry[], calledOut: (e: TimeEntry) => boolean, end: ISOInstant, start: ISOInstant, daily: number): number {
  const near = (hours: number, from: ISOInstant) => new Date(new Date(from).getTime() + hours * 3600_000).toISOString();
  const [first, last] = [near(-24, start), near(24, end)];
  const work = entries.filter((e) => e.type !== 'oncall' && e.startAt && e.endAt && e.endAt > first && e.startAt < last).sort((a, b) => a.startAt!.localeCompare(b.startAt!));
  if (!work.some((e) => (e.endAt === end || e.startAt === start) && calledOut(e))) return 0;
  const regular = work.filter((e) => !calledOut(e));
  const from = regular.filter((e) => e.endAt! <= end).reduce((m, e) => (e.endAt! > m ? e.endAt! : m), first);
  const to = regular.filter((e) => e.startAt! >= start).reduce((m, e) => (e.startAt! < m ? e.startAt! : m), last);
  if (minutesBetween(from, to) < daily) return 0;
  let [longest, at] = [0, from];
  for (const e of work.filter((x) => calledOut(x) && x.startAt! >= from && x.startAt! < to)) {
    longest = Math.max(longest, minutesBetween(at, e.startAt!));
    if (e.endAt! > at) at = e.endAt!;
  }
  return Math.max(longest, minutesBetween(at, to));
}

/** Takes the automatic break off shifts that need one and have none recorded; the minutes by the day of the bookings they come off. */
function deductBreaks(shiftsByDay: Map<ISODate, Shift[]>, rules: OrgRules): Map<ISODate, number> {
  const out = new Map<ISODate, number>();
  if (!rules.autoBreakDeduction || !rules.fixedBreakAgreement) return out;
  for (const s of Array.from(shiftsByDay.values()).flat()) {
    if (s.workedMinutes <= rules.breakAfterMinutes || s.pauseMinutes >= rules.minBreakMinutes) continue;
    let left = rules.minBreakMinutes - s.pauseMinutes;
    s.workedMinutes -= left;
    s.pauseMinutes += left;
    for (const e of s.bookings) {
      const taken = Math.min(left, entryNetMinutes(e, rules));
      left -= taken;
      out.set(e.date, (out.get(e.date) ?? 0) + taken);
    }
  }
  return out;
}

/** Worked minutes of one person by day, as the evaluation of the month counts them; bookings without an end do not count. */
export function workedByDay(entries: TimeEntry[], rules: OrgRules): Map<ISODate, number> {
  const out = new Map<ISODate, number>();
  for (const e of entries) if (countsAsWork(e, rules) && !(e.startAt && !e.endAt)) out.set(e.date, (out.get(e.date) ?? 0) + entryNetMinutes(e, rules));
  for (const [date, minutes] of deductBreaks(groupShifts(entries, rules, (e) => countsAsWork(e, rules)).byDay, rules)) out.set(date, Math.max(0, (out.get(date) ?? 0) - minutes));
  return out;
}

/**
 * Minutes of a booking on each calendar day it touches. When a break was taken is not recorded, so it only shortens a
 * share that is longer than the net time of the booking (in favour of the employee).
 */
function minutesByDay(e: TimeEntry, net: number, timeZone: string): Array<[ISODate, number]> {
  if (!e.startAt || !e.endAt) return [[e.date, net]];
  const out: Array<[ISODate, number]> = [];
  for (const d of eachDay(toISODate(e.startAt, timeZone), toISODate(e.endAt, timeZone))) {
    const [from, to] = [localDateTimeToInstant(d, '00:00', timeZone), localDateTimeToInstant(addDays(d, 1), '00:00', timeZone)];
    const minutes = workedWithin({ startAt: e.startAt, endAt: e.endAt, breaks: e.breaks }, (a, b) => Math.max(0, minutesBetween(a > from ? a : from, b < to ? b : to)));
    if (minutes > 0) out.push([d, Math.min(minutes, net)]);
  }
  return out;
}

/**
 * How much of the overtime of a shift lies on the days that `counts` names, and by `otherwise` on the others. Overtime is
 * the end of the work: `skip` minutes from the end are left out, the `take` minutes before them are looked at. No minute
 * counts twice.
 */
function minutesAtEnd(s: Shift, skip: number, take: number, rules: OrgRules, tz: string, counts: (d: ISODate) => boolean, otherwise: (from: ISOInstant, to: ISOInstant) => number = () => 0): number {
  let found = 0;
  for (let i = s.bookings.length - 1; i >= 0 && take > 0; i--) {
    const e = s.bookings[i];
    const net = entryNetMinutes(e, rules);
    const skipped = Math.min(skip, net);
    const taken = Math.min(take, net - skipped);
    skip -= skipped;
    take -= taken;
    if (!taken) continue;
    if (!e.startAt || !e.endAt) {
      if (counts(e.date)) found += taken;
      continue;
    }
    const iso = (time: number) => new Date(time).toISOString();
    const breaks = (e.breaks ?? []).map((b) => ({ start: iso(Date.parse(b.start)), end: iso(Date.parse(b.end)) })).sort((x, y) => (x.end < y.end ? 1 : -1));
    /** The time after which so much was worked; breaks of which the time is known are gone over. */
    const at = (workedAfter: number) => iso(breaks.reduce((t, b) => (Date.parse(b.end) > t ? t - minutesBetween(b.start, b.end) * 60000 : t), Date.parse(e.endAt!) - workedAfter * 60000));
    const [from, to] = [at(skipped + taken), at(skipped)];
    for (const d of eachDay(toISODate(from, tz), toISODate(to, tz))) {
      const [dayStart, dayEnd] = [localDateTimeToInstant(d, '00:00', tz), localDateTimeToInstant(addDays(d, 1), '00:00', tz)];
      const [a, b] = [from > dayStart ? from : dayStart, to < dayEnd ? to : dayEnd];
      const inside = (x: string, y: string) => {
        const [p, q] = [x > a ? x : a, y < b ? y : b];
        return q > p ? (counts(d) ? minutesBetween(p, q) : otherwise(p, q)) : 0;
      };
      if (b > a) found += workedWithin({ startAt: a, endAt: b, breaks }, inside);
    }
  }
  return found;
}

function v(code: Violation['code'], severity: Violation['severity'], date: ISODate, message: string, legalRef: string, extra: Partial<Violation> = {}): Violation {
  return { code, severity, date, message, legalRef, ...extra };
}

/** The longest normal day there is for work that is largely readiness (§ 5 AZG). */
const READINESS_DAY_MINUTES = 720;

/** Evaluate one calendar month for one employee. */
export function evaluatePeriod(input: EvaluateInput): PeriodSummary & { extraWeeks?: ExtraWeek[] } {
  const all = evaluateContract(input);
  const summary = input.rules.farm ? { ...all, violations: all.violations.map(byFarmLaw), days: all.days.map((d) => ({ ...d, violations: d.violations.map(byFarmLaw) })), weeks: all.weeks.map((w) => ({ ...w, violations: w.violations.map(byFarmLaw) })) } : all;
  return input.employment.freelance ? hoursOnly(summary) : summary;
}

/** With a free contract what was worked is what is due. The findings about long days and short rests stay. */
function hoursOnly({ settlement: _, allInOvertime: _a, differenceMinutes: _d, extraWeeks: _e, rosterOverMinutes: _r, rosterOverToDate: _t, holidayPaidMinutes: _h, ...s }: PeriodSummary & { extraWeeks?: ExtraWeek[] }): PeriodSummary {
  // overtime that nobody does needs no order either, and there is no flexitime to keep to
  const stays = (x: Violation) => x.code !== 'NORMAL_DAILY_EXCEEDED' && !x.code.startsWith('FLEX_');
  const violations = s.violations.filter(stays);
  return {
    ...s,
    violations,
    warnCount: violations.filter((x) => x.severity === 'warn').length,
    days: s.days.map(({ holidayPaidMinutes: _p, ...d }) => ({ ...d, targetMinutes: d.workedMinutes, creditMinutes: 0, timeCompMinutes: 0, overtimeMinutes: 0, violations: d.violations.filter(stays) })),
    weeks: s.weeks.map((w) => ({ ...w, targetMinutes: w.workedMinutes, overtimeMinutes: 0 })),
    // a public holiday is paid to employees only
    holidayDays: 0,
    targetMinutes: s.workedMinutes,
    creditMinutes: 0,
    timeCompMinutes: 0,
    overtimeMinutes: 0,
    overtime50Minutes: 0,
    overtime100Minutes: 0,
    mehrarbeitMinutes: 0,
    balanceEndMinutes: s.balanceStartMinutes + bookedMinutes({ bookings: s.bookings }),
  };
}

function evaluateContract(input: EvaluateInput): PeriodSummary & { extraWeeks?: ExtraWeek[] } {
  const { rules, employment: emp, userId, year, month } = input;
  const tz = rules.timeZone || 'Europe/Vienna';
  const now = input.now ?? new Date().toISOString();
  const today = toISODate(now, tz);
  const { from, to } = monthRange(year, month);
  const holidays = holidayMap(yearsInRange(addDays(from, -14), addDays(to, 14)), rules.extraHolidays, input.customHolidays);
  const absenceByDay = expandAbsences(input.absences, !!input.includeRequestedAbsences, addDays(from, -150), addDays(to, 14)); // 17 weeks for the average

  // group entries by work date
  // the days of another time with the company belong to its own months, also where both meet in one week
  const ownEntries = input.entries.filter((e) => e.userId === userId && !inOtherJob(emp, e.date));
  const { timed, shifts, byDay: shiftsByDay, overlaps, gaps } = groupShifts(ownEntries, rules, (e) => countsAsWork(e, rules), isDriver(emp) ? fullRest(rules) : undefined);
  const free = freeTimes(timed);
  const untimed = new Set(ownEntries.filter((e) => !e.startAt && e.type !== 'oncall').map((e) => e.date));
  const byDate = new Map<ISODate, TimeEntry[]>();
  for (const e of ownEntries) {
    const list = byDate.get(e.date) ?? [];
    list.push(e);
    byDate.set(e.date, list);
  }
  for (const list of byDate.values()) list.sort((a, b) => (a.startAt ?? '').localeCompare(b.startAt ?? ''));

  /** Hours of a shift that are no overtime yet, by the contract of its day. */
  const settling = emp.recordsTime === false ? null : overtimeRulesFor(rules, year, month);
  const dailyLimit = (date: ISODate) => {
    const c = contractOn(emp, date);
    if (c.readinessWeekMinutes) return Math.max(rules.overtimeThresholdDailyMinutes, READINESS_DAY_MINUTES);
    if (c.gleitzeit) return Math.max(rules.overtimeThresholdDailyMinutes, 600);
    // long days that the contract agrees on are no overtime; settled as such they would be missing in the account. Without
    // hours for each day that is only known from the working days, and days
    // of a month without the rule stay as that month reports them, or a week across both would count them twice.
    const usual = Math.max(rules.overtimeThresholdDailyMinutes, averagingWeek(c) ? agreedDay(600, c.workDays.length) : 0);
    if (emp.recordsTime !== false && c.dailyPattern && c.targetMode !== 'plan') return Math.max(usual, agreedDay(dailyTargetMinutes(c, isoWeekday(date)), c.workDays.length));
    if (emp.recordsTime === false || !overtimeRulesFor(rules, Number(date.slice(0, 4)), Number(date.slice(5, 7)))) return usual;
    if (c.targetMode !== 'plan') return Math.max(usual, agreedDay(dailyTargetMinutes(c, isoWeekday(date)), c.workDays.length));
    // a roster may spread the hours of the contract over fewer, longer days, but not add any
    const monday = weekStart(date);
    const shiftsPlanned = Array.from(eachDay(monday, addDays(monday, 6)), (d) => input.plannedMinutes?.[d] ?? 0).filter((m) => m > 0);
    return shiftsPlanned.reduce((n, m) => n + m, 0) <= c.weeklyMinutes ? Math.max(usual, agreedDay(input.plannedMinutes?.[date] ?? 0, shiftsPlanned.length)) : usual;
  };

  // ---- per-day evaluation (we evaluate a wider window for rest/week checks, but report only the month)
  const windowFrom = addDays(weekStart(from), -7);
  const windowTo = addDays(to, 7 - isoWeekday(to)); // end of the ISO week containing `to`
  const dayResults = new Map<ISODate, DayResult>();
  /** Hours of the contract, also for days before the time account starts – extra hours of part-time staff need them. */
  const contractByDay = new Map<ISODate, { target: number; off: number; holiday: number; timeOff: number; school: number; unpaid: number }>();
  const specialMinutes = new Map<ISODate, { sunday: number; holiday: number }>();
  const autoBreaks = deductBreaks(shiftsByDay, rules);

  for (const date of eachDay(windowFrom, windowTo)) {
    const weekday = isoWeekday(date);
    const hol = holidays.get(date);
    const { baseMinutes: baseTarget, holidayShare, absences } = workdayOf(date, emp, holidays, absenceByDay, input.plannedMinutes);
    const entries = byDate.get(date) ?? [];
    const violations: Violation[] = [];

    let worked = 0;
    let travel = 0;
    let ride = 0;
    let oncall = 0;
    let breaks = 0;
    let night = 0;
    let firstStart: ISOInstant | null = null;
    let lastEnd: ISOInstant | null = null;
    const locations: Partial<Record<EntryLocation, number>> = {};
    const projects: Record<string, number> = {};
    let sunday = 0;
    const onHoliday = new Map<Holiday, number>();

    for (const e of entries) {
      const net = entryNetMinutes(e, rules);
      if (e.startAt && !e.endAt) {
        if (compareISODate(e.date, today) < 0) {
          violations.push(v('ENTRY_OPEN', 'warn', date, 'Buchung ohne Ende – bitte Ende nachtragen.', 'AZG § 26 Abs 1', { entryIds: [e.id] }));
        }
        continue;
      }
      if (emp.recordMode === 'duration_only' && !e.startAt && e.durationMinutes == null) {
        violations.push(v('DURATION_ONLY_WITHOUT_DURATION', 'warn', date, 'Buchung ohne Dauer.', 'AZG § 26 Abs 3', { entryIds: [e.id] }));
        continue;
      }
      if (e.startAt && e.endAt) {
        if (!firstStart || e.startAt < firstStart) firstStart = e.startAt;
        if (!lastEnd || e.endAt > lastEnd) lastEnd = e.endAt;
      }
      if (e.type === 'oncall') {
        oncall += net;
        continue;
      }
      breaks += Math.max(0, e.breakMinutes || 0);
      if (isTravel(e.type)) {
        travel += net;
        if (e.type === 'ride') ride += net;
        if (!rules.travelCountsAsWork) continue;
      }
      worked += net;
      if (e.startAt && e.endAt) night += Math.min(net, workedWithin({ startAt: e.startAt, endAt: e.endAt, breaks: e.breaks }, (a, b) => nightOverlapMinutes(a, b, rules.nightStart, rules.nightEnd, tz)));
      for (const [d, minutes] of minutesByDay(e, net, tz)) {
        if (isoWeekday(d) === 7) sunday += minutes;
        const h = holidays.get(d);
        if (h) onHoliday.set(h, (onHoliday.get(h) ?? 0) + minutes);
      }
      locations[e.location] = (locations[e.location] ?? 0) + net;
      const pk = e.projectId ?? 'none';
      projects[pk] = (projects[pk] ?? 0) + net;
    }

    // time between two bookings of a shift is a break (AZG § 11)
    violations.push(...(overlaps.get(date) ?? []));
    breaks += gaps.get(date) ?? 0;
    const dayShifts = shiftsByDay.get(date) ?? [];

    // auto break deduction (transparent, only when configured and no break recorded)
    const autoBreak = autoBreaks.get(date) ?? 0;
    worked = Math.max(0, worked - autoBreak);
    breaks += autoBreak;
    night = Math.min(worked, night);
    sunday = Math.min(worked, sunday);
    const holidayWork = Array.from(onHoliday, ([h, minutes]) => ({ ...h, minutes: Math.min(worked, minutes) })).filter((h) => h.minutes > 0);
    specialMinutes.set(date, { sunday, holiday: holidayWork.filter((h) => h.statutory).reduce((s, h) => s + h.minutes, 0) });

    // a holiday comes first, absences only take what is left of the day: vacation never costs a holiday
    const holidayFactor = hol?.factor ?? 0;
    const share = (of: (t: AbsenceType) => boolean) => absences.reduce((sum, a) => sum + (of(a.type) ? a.portion : 0), 0);
    const beforeAccount = emp.recordsTime === false || (!!emp.trackingStart && date < emp.trackingStart);
    const contract = Math.round(baseTarget * (1 - share((t) => t === 'unpaid')));
    const target = beforeAccount ? 0 : contract;
    const timeOff = Math.round(baseTarget * share((t) => t === 'time_comp'));
    const timeComp = beforeAccount ? 0 : timeOff;
    const paid = share((t) => t !== 'unpaid' && t !== 'time_comp');
    const paidMinutes = Math.round(baseTarget * (holidayShare + paid));
    const credit = beforeAccount ? 0 : paidMinutes;
    contractByDay.set(date, { target: contract, off: paidMinutes + timeOff, holiday: Math.round(baseTarget * holidayShare), timeOff, school: Math.round(baseTarget * share((t) => t === 'training')), unpaid: baseTarget > 0 ? share((t) => t === 'unpaid') : Math.min(share((t) => t === 'unpaid'), 1 - holidayFactor) });
    if (worked > 0 && baseTarget > 0 && absences.length && holidayShare + share((t) => t !== 'time_comp') >= 1) {
      violations.push(v('ENTRY_ON_ABSENCE_DAY', 'warn', date, 'Arbeitszeit an einem Abwesenheitstag gebucht.', 'Plausibilität'));
    }

    // daily checks
    const dailyOvertimeThreshold = dailyLimit(date);
    const { maxDailyMinutes } = rulesOn(rules, date);
    for (const s of dayShifts) {
      // travel without driving may go beyond the limits, the work itself may not
      const bound = s.workedMinutes - rideMinutesOf(s, rules);
      if (bound > maxDailyMinutes) {
        violations.push(v('DAILY_MAX_EXCEEDED', 'error', date, `Tagesarbeitszeit ${formatMinutes(bound)} h überschreitet die Höchstgrenze von ${formatMinutes(maxDailyMinutes)} h.`, bound < s.workedMinutes ? 'AZG §§ 9 Abs 1, 20b' : 'AZG § 9 Abs 1', { minutes: bound - maxDailyMinutes }));
      } else if (bound > dailyOvertimeThreshold && bound > 600) {
        violations.push(v('NORMAL_DAILY_EXCEEDED', 'warn', date, `Tagesarbeitszeit ${formatMinutes(bound)} h liegt über 10 h – nur mit Überstundenanordnung bzw. Gleitzeitregelung zulässig.`, 'AZG §§ 3, 4b, 7', { minutes: bound - dailyOvertimeThreshold }));
      }
      const needed = breakNeeded(s.workedMinutes, isDriver(emp), rules);
      if (s.workedMinutes > rules.breakAfterMinutes && s.pauseMinutes < needed && !rules.fixedBreakAgreement && s.start) {
        const extra = { minutes: needed - s.pauseMinutes };
        if (needed > rules.minBreakMinutes) violations.push(v('BREAK_MISSING', 'error', date, `Bei mehr als 9 h Arbeitszeit ist beim Lenken eine Ruhepause von mindestens ${needed} Minuten zu halten (erfasst: ${s.pauseMinutes} min).`, 'AZG § 13c', extra));
        else violations.push(v('BREAK_MISSING', 'error', date, `Bei mehr als ${formatMinutes(rules.breakAfterMinutes)} h Arbeitszeit ist eine Ruhepause von mindestens ${needed} Minuten zu halten (erfasst: ${s.pauseMinutes} min).`, 'AZG § 11 Abs 1', extra));
      }
    }
    if (contractOn(emp, date).gleitzeit) {
      const outside = Math.min(worked, outsideFrame(entries, rules));
      if (outside > 0) violations.push(v('FLEX_FRAME', 'warn', date, `${formatMinutes(outside)} h außerhalb des Gleitzeitrahmens (${rules.flexFrame!.start}–${rules.flexFrame!.end}): Das sind in der Regel Überstunden.`, 'AZG § 4b Abs 3', { minutes: outside }));
      // nothing can be said of a day that is partly off or not over yet, has a booking without times, or follows a roster
      const comparable = baseTarget > 0 && !absences.length && !holidayShare && compareISODate(date, today) < 0 && contractOn(emp, date).targetMode !== 'plan' && entries.every((e) => e.type === 'oncall' || (e.startAt && e.endAt));
      const core = comparable ? missesCore(dayShifts.flatMap((s) => s.all), rules, date) : null;
      if (core) violations.push(v('FLEX_CORE', 'warn', date, `Kernzeit ${rules.flexCore!.start}–${rules.flexCore!.end}, gearbeitet von ${core.from} bis ${core.until}.`, 'Gleitzeitvereinbarung'));
    }
    if (night > 0) {
      violations.push(v('NIGHT_WORK', 'info', date, `${formatMinutes(night)} h Nachtarbeit (${rules.nightStart}–${rules.nightEnd}).`, 'AZG § 12a / KV', { minutes: night }));
    }
    if (sunday > 0) {
      violations.push(v('SUNDAY_WORK', 'info', date, `Sonntagsarbeit ${formatMinutes(sunday)} h – nur mit Ausnahme nach ARG zulässig.`, 'ARG §§ 3, 10 ff', { minutes: sunday }));
    }
    for (const h of holidayWork.filter((x) => x.statutory)) {
      violations.push(v('HOLIDAY_WORK', 'info', date, `Arbeit am Feiertag (${h.name}) ${formatMinutes(h.minutes)} h – Feiertagsentgelt/Zuschlag beachten.`, 'ARG §§ 7, 9', { minutes: h.minutes }));
    }

    const overtime = dayShifts.reduce((sum, s) => sum + Math.max(0, s.workedMinutes - dailyOvertimeThreshold), 0);
    if (emp.azgExempt) {
      for (let i = violations.length - 1; i >= 0; i--) if (!['ENTRY_OVERLAP', 'ENTRY_OPEN', 'ENTRY_ON_ABSENCE_DAY', 'DURATION_ONLY_WITHOUT_DURATION'].includes(violations[i].code)) violations.splice(i, 1);
    }

    dayResults.set(date, {
      date,
      weekday,
      isHoliday: !!hol,
      holidayName: hol?.name,
      holidayFactor,
      isWorkDay: baseTarget > 0,
      targetMinutes: target,
      workedMinutes: worked,
      travelMinutes: travel,
      ...(ride ? { rideMinutes: ride } : {}),
      oncallMinutes: oncall,
      breakMinutes: breaks,
      autoBreakMinutes: autoBreak,
      nightMinutes: night,
      creditMinutes: credit,
      timeCompMinutes: timeComp,
      absenceType: absences[0]?.type,
      absencePortion: absences[0]?.portion,
      ...(absences.length > 1 || absences[0]?.minutes ? { absences } : {}),
      ...(beforeAccount ? { beforeAccount } : {}),
      overtimeMinutes: overtime,
      ...(!contractOn(emp, date).gleitzeit && dailyOvertimeThreshold > rules.overtimeThresholdDailyMinutes ? { agreedMinutes: dailyOvertimeThreshold } : {}),
      firstStart,
      lastEnd,
      locations,
      projects,
      entries,
      violations,
    });
  }

  // ---- rest period between the shifts of consecutive working days (11 h)
  const ordered = Array.from(dayResults.values()).sort((a, b) => compareISODate(a.date, b.date));
  const calledOut = callOuts(ownEntries, input.plannedMinutes);
  if (rules.freeSaturday && !emp.everySaturday && !emp.azgExempt)
    for (const date of workedFreeSaturdays(ownEntries.filter((e) => countsAsWork(e, rules)), tz))
      if (contractOn(emp, date).workDays.some((x) => x !== 6))
        dayResults.get(date)?.violations.push(v('FREE_SATURDAY', 'warn', date, 'Am Samstag davor nach 13 Uhr gearbeitet: Dieser Samstag ist laut Kollektivvertrag frei.', 'KV Handel'));

  let prevEnd: ISOInstant | null = null;
  let prev: Leg | null = null;
  const rests: Rest[] = [];
  /** A shift with a break of three hours and more in it. */
  const isSplit = (s: Leg) => longestPause(s.all) >= SPLIT_BREAK_MINUTES;
  const inSplitShifts = emp.splitRest && !emp.azgExempt && !isDriver(emp);
  let shortRests = 0; // of a driver, since the last weekly rest
  for (const shift of isDriver(emp) ? shifts.flatMap(legsOf) : shifts) {
    const d = dayResults.get(shift.date);
    const short = !!(inSplitShifts && prev && isSplit(prev) && !isYouth(emp, shift.date)) && minutesBetween(prevEnd!, shift.start) >= SPLIT_REST_MINUTES && minutesBetween(prevEnd!, shift.start) < rules.minDailyRestMinutes;
    // on a day without times nobody knows how long the rest was
    if (inSplitShifts && prev && ![...eachDay(prev.date, shift.date)].some((x) => untimed.has(x))) rests.push({ date: shift.date, minutes: minutesBetween(prevEnd!, shift.start), short });
    const driving = isDriver(emp) && !isYouth(emp, shift.date);
    const daily = driving ? fullRest(rules) : rules.minDailyRestMinutes;
    const [before, gap] = [prev, prevEnd ? minutesBetween(prevEnd, shift.start) : 0];
    if (gap >= SHORT_WEEKLY_REST_MINUTES && ![...eachDay(before!.date, shift.date)].some((x) => untimed.has(x))) shortRests = 0;
    const counted = driving && gap >= DRIVER_REST_MINUTES && gap < daily && longestPause(before!.all) < REST_PART_MINUTES;
    if (counted) shortRests++;
    const allowed = driving && gap >= DRIVER_REST_MINUTES && (!counted || shortRests <= SHORT_RESTS);
    prev = shift;
    if (prevEnd && d) {
      const rest = minutesBetween(prevEnd, shift.start);
      if (rest >= 0 && rest < daily && !short && !allowed && !emp.azgExempt) {
        if (restAroundCallOut(ownEntries, calledOut, prevEnd, shift.start, daily) >= CALL_OUT_REST_MINUTES) d.violations.push(v('REST_TOO_SHORT', 'warn', d.date, 'Ruhezeit durch einen Einsatz in der Rufbereitschaft unterbrochen. Innerhalb von zwei Wochen muss dafür eine andere Ruhezeit um 4 h länger sein.', 'AZG § 20a Abs 2'));
        else if (counted) d.violations.push(v('REST_TOO_SHORT', 'error', d.date, `Nur ${formatMinutes(rest)} h Ruhezeit seit dem Vortag, zum ${shortRests}. Mal seit der letzten Wochenruhe. Weniger als ${formatMinutes(daily)} h sind beim Lenken höchstens dreimal erlaubt.`, 'VO (EG) 561/2006 Art 8', { minutes: daily - rest }));
        else if (driving) d.violations.push(v('REST_TOO_SHORT', 'error', d.date, `Nur ${formatMinutes(rest)} h Ruhezeit seit dem Vortag. Beim Lenken sind es ${formatMinutes(daily)} h, höchstens dreimal zwischen zwei Wochenruhen ${formatMinutes(DRIVER_REST_MINUTES)} h.`, 'VO (EG) 561/2006 Art 8', { minutes: daily - rest }));
        else d.violations.push(v('REST_TOO_SHORT', 'error', d.date, `Nur ${formatMinutes(rest)} h Ruhezeit seit dem Vortag (mindestens ${formatMinutes(daily)} h).`, 'AZG § 12 Abs 1', { minutes: daily - rest }));
      }
    }
    if (!prevEnd || shift.end > prevEnd) prevEnd = shift.end;
  }
  if (rests.some((r) => r.short && r.date >= from && r.date <= to)) {
    // whoever is at home now has a rest that goes on; later than five weeks after the month nobody looks
    const seen = localDateTimeToInstant(addDays(to, MAKE_UP_WINDOW_DAYS + 1), '00:00', tz);
    const until = now < seen ? now : seen;
    if (prevEnd && until > prevEnd) rests.push({ date: toISODate(until, tz), minutes: minutesBetween(prevEnd, until), short: false });
    const open = openRests(rests, rules.minDailyRestMinutes, rules.weeklyRestMinutes).filter((r) => r.date >= from && r.date <= to);
    const [first, last] = [open[0], open[open.length - 1]];
    const minutes = open.reduce((n, r) => n + r.minutes, 0);
    if (last)
      dayResults.get(last.date)?.violations.push(v('SPLIT_REST', first.until < today ? 'warn' : 'info', last.date, `Nach geteilten Diensten war die Ruhezeit ${rests.filter((r) => r.short && r.date >= from && r.date <= to).length}-mal kürzer als ${formatMinutes(rules.minDailyRestMinutes)} h. ${formatMinutes(minutes)} h davon sind noch durch längere Ruhezeiten auszugleichen, die ersten bis ${first.until.split('-').reverse().map(Number).join('.')}.`, 'AZG § 12 Abs 2a', { minutes }));
  }

  // ---- weeks
  const weeks = new Map<string, WeekResult & { days: DayResult[] }>();
  for (const d of ordered) {
    const key = isoWeekKey(d.date);
    const w = weeks.get(key) ?? { isoWeek: key, workedMinutes: 0, targetMinutes: 0, overtimeMinutes: 0, violations: [], days: [] };
    w.workedMinutes += d.workedMinutes;
    w.targetMinutes += d.targetMinutes;
    if (input.plannedMinutes?.[d.date] !== undefined) w.roster = true;
    w.days.push(d);
    weeks.set(key, w);
  }
  const weeklyThreshold = rules.overtimeThresholdWeeklyMinutes;
  const isRestDay = (d: ISODate) => isoWeekday(d) === 7 || !!holidays.get(d)?.statutory;
  const dailyOvertime = (s: Shift) => Math.max(0, s.workedMinutes - dailyLimit(s.date));
  const { start: lateFrom, end: lateTo } = rules.overtimeNight ?? { start: rules.nightStart, end: rules.nightEnd };
  const premiumMinutes = (s: Shift, skip: number, take: number) => minutesAtEnd(s, skip, take, rules, tz, (d) => rules.doubleOnRestDays !== false && isRestDay(d), rules.doubleAtNight !== false ? (a, b) => nightOverlapMinutes(a, b, lateFrom, lateTo, tz) : () => 0);
  /** Part of the overtime beyond the weekly limit – the last hours of the week – at night, on Sundays and holidays. */
  const weeklyPremium = (w: { days: DayResult[]; overtimeMinutes: number }) => {
    let left = w.overtimeMinutes;
    let premium = 0;
    const holidayPay = new Map(w.days.map((d) => [d.date, d.holidayPaidMinutes ?? 0]));
    for (const s of w.days.flatMap((d) => shiftsByDay.get(d.date) ?? []).reverse()) {
      // hours that are paid as work on a holiday are not the ones beyond the week
      const paid = Math.min(holidayPay.get(s.date) ?? 0, s.workedMinutes - dailyOvertime(s));
      holidayPay.set(s.date, (holidayPay.get(s.date) ?? 0) - paid);
      const take = Math.min(left, s.workedMinutes - dailyOvertime(s) - paid);
      premium += premiumMinutes(s, dailyOvertime(s), take);
      left -= take;
    }
    return premium;
  };
  const readiness = (lastDay: ISODate) => contractOn(emp, lastDay).readinessWeekMinutes ?? 0;
  /** With flexitime a week up to 50 hours is credit until the period ends; settled as overtime it would be gone from there. */
  const inFlexitime = (lastDay: ISODate) => !!settling && contractOn(emp, lastDay).gleitzeit && !readiness(lastDay);
  /** With two weeks in turn the limits of a week move with its hours: on average they are those of every other contract. */
  const turn = (day: ISODate) => contractOn(emp, day).weeklyMinutes - agreedOn(emp, day).weeklyMinutes;
  const weeklyLimit = (lastDay: ISODate) => (inFlexitime(lastDay) ? Math.max(weeklyThreshold, 3000) : Math.max(weeklyThreshold, readiness(lastDay), averagingWeek(contractOn(emp, lastDay))) + turn(lastDay));
  /**
   * Hours of paid days off, which count towards the week as if they had been worked: whoever works on Saturday after a
   * public holiday, vacation or sick leave does overtime like in any other week. Not time off in lieu, which is time that
   * was moved, nor flexitime, where the hours worked count. What somebody worked on such a day all the same is there already.
   */
  const paidOff = (days: DayResult[]) => {
    const open = (d: DayResult) => {
      const c = contractByDay.get(d.date)!;
      const normal = (shiftsByDay.get(d.date) ?? []).reduce((n, s) => n + s.workedMinutes - dailyOvertime(s), 0);
      return contractOn(emp, d.date).gleitzeit ? 0 : Math.max(0, Math.min(c.off - c.timeOff, c.target - c.timeOff - normal));
    };
    // without a shift they stand for what the roster left open of the contract, never for more
    const byRoster = (d: DayResult) => contractOn(emp, d.date).targetMode === 'plan';
    const unplanned = days.filter((d) => byRoster(d) && !input.plannedMinutes?.[d.date]);
    const shifts = days.reduce((n, d) => n + (unplanned.includes(d) ? 0 : contractByDay.get(d.date)!.target), 0);
    const loose = unplanned.length ? Math.min(unplanned.reduce((n, d) => n + open(d), 0), Math.max(0, contractOn(emp, unplanned[0].date).weeklyMinutes - shifts)) : 0;
    return loose + days.reduce((n, d) => n + (unplanned.includes(d) ? 0 : open(d)), 0);
  };
  for (const w of weeks.values()) {
    const normal = w.workedMinutes - w.days.reduce((n, d) => n + d.overtimeMinutes, 0);
    w.overtimeMinutes = Math.max(0, Math.min(normal, normal + paidOff(w.days) - weeklyLimit(w.days[w.days.length - 1].date)));
  }

  // ---- work on a public holiday that is paid: as much as the holiday itself is worth, and no overtime. What goes
  // beyond, or work on a holiday that was a free day anyway, is time, extra hours or overtime like on every other day.
  for (const d of ordered) {
    const own = contractOn(emp, d.date);
    if (inOtherJob(emp, d.date)) continue;
    const before = input.holidayPayBefore?.[d.date];
    if (before !== undefined) {
      if (before > 0) d.holidayPaidMinutes = before;
      continue;
    }
    if (!paysHoliday(rules, emp.holidayRule, own.allIn, d.date) || emp.recordsTime === false || !holidays.get(d.date)?.statutory || d.weekday === 7) continue;
    /** Hours of a shift that lie in the holiday; the last ones of its day, and `alsoOver` before them, are overtime. */
    const inHoliday = (s: Shift, alsoOver = 0) => {
      const over = dailyOvertime(s) + alsoOver;
      const all = s.bookings.reduce((n, e) => {
        const net = entryNetMinutes(e, rules);
        const days = minutesByDay(e, net, tz);
        // within one day it is the time as it was rounded
        return n + (days.length === 1 && days[0][0] === d.date ? net : (days.find(([day]) => day === d.date)?.[1] ?? 0));
      }, 0);
      return Math.max(0, Math.min(s.workedMinutes - over, all - minutesAtEnd(s, 0, over, rules, tz, (day) => day === d.date)));
    };
    const shiftsOfDay = shiftsByDay.get(d.date) ?? [];
    // Holiday rest may begin with the end of a night shift (§ 7 ARG). So the night before is paid only as far as somebody
    // also works on the holiday itself: alone it was the work of its own day, and paying it would leave a debt.
    let weekly = d.weekday === 1 ? (weeks.get(isoWeekKey(addDays(d.date, -1)))?.overtimeMinutes ?? 0) : 0;
    let nightBefore = 0;
    for (const s of [...(shiftsByDay.get(addDays(d.date, -1)) ?? [])].reverse()) {
      const over = Math.min(weekly, s.workedMinutes - dailyOvertime(s));
      weekly -= over;
      nightBefore += inHoliday(s, over);
    }
    const paid = Math.min(contractByDay.get(d.date)!.holiday, shiftsOfDay.reduce((n, s) => n + s.workedMinutes - dailyOvertime(s), 0), shiftsOfDay.reduce((n, s) => n + inHoliday(s), 0) + nightBefore);
    if (paid > 0) d.holidayPaidMinutes = paid;
  }

  // hours of the target that had to be worked: holidays, sick leave and time off are in the account in their own right
  const toWork = (d: DayResult) => {
    const c = contractByDay.get(d.date)!; // also before the account begins
    const must = Math.max(0, c.target - c.off);
    // whoever works on the holiday all the same does the hours of the roster
    const normal = (shiftsByDay.get(d.date) ?? []).reduce((n, s) => n + s.workedMinutes - dailyOvertime(s), 0);
    return must + Math.min(c.holiday, Math.max(0, normal - must));
  };
  const longDay = (d: DayResult) => Math.max(0, toWork(d) - dailyLimit(d.date));
  const plannedOver = (d: DayResult) => Math.min(d.overtimeMinutes, longDay(d));
  /** Overtime of the week that the roster had planned, beyond that of its single days. */
  const plannedWeekly = (w: { days: DayResult[]; overtimeMinutes: number }) => Math.min(w.overtimeMinutes, Math.max(0, w.days.reduce((n, d) => n + toWork(d) - plannedOver(d), 0) + paidOff(w.days) - weeklyLimit(w.days[w.days.length - 1].date)));

  // overtime and extra hours of a week belong to the month in which it ends – for leavers to the month of their last day
  const closingDay = (w: { days: DayResult[] }) => {
    const [first, last] = [w.days[0].date, w.days[w.days.length - 1].date];
    if (!emp.endDate || emp.endDate < first || emp.endDate >= last) return last;
    return w.days.reduce((day, d) => (d.workedMinutes > 0 && d.date > day ? d.date : day), emp.endDate);
  };
  const mehrarbeitByWeek = new Map<string, number>();
  const contractByWeek = new Map<string, number>();
  /**
   * Extra hours that fall under the collective agreement and not under the 25 % of § 19d: those between its week and the
   * later begin of overtime. With no or a smaller surcharge for them, part-time work has as many in a week, the first
   * ones beyond the contract (§ 19d Abs 3c AZG).
   */
  const differenceIn = (w: { isoWeek: string }) => {
    const [extra, contract] = [mehrarbeitByWeek.get(w.isoWeek) ?? 0, contractByWeek.get(w.isoWeek) ?? 0];
    // the longer week of readiness is the one of the collective agreement
    const most = hasDifference(rules) && !weeks.get(w.isoWeek)?.days.some((d) => readiness(d.date)) ? 2400 - rules.normalWeeklyMinutes : 0;
    return Math.min(extra, most, rules.differenceSurcharge === 'low' ? Infinity : Math.max(0, contract + extra - rules.normalWeeklyMinutes));
  };
  const extraByWeek = new Map<string, ExtraWeek>();
  /**
   * With a roster: what it had planned beyond the contract (without the overtime worked, which is settled on its own), of
   * that what counts by yesterday evening and what may make up for a shorter week, how far it stays below, and how far the
   * hours worked stay below as well. `held` is `over` without the extra hours that made up for such a week.
   */
  const rosterByWeek = new Map<string, { over: number; toDate: number; level: number; levelToDate: number; short: number; left: number; held: number }>();
  /** Planned overtime that stays in the account because no rule settles it: only what goes beyond the contract, by day and by week. */
  const plannedKept = new Map<string, number>();
  for (const w of weeks.values()) {
    const dailyOT = w.days.reduce((s, d) => s + d.overtimeMinutes, 0);
    const lastDay = w.days[w.days.length - 1].date;
    const flexible = inFlexitime(lastDay);
    const bound = w.workedMinutes - w.days.reduce((n, d) => n + (shiftsByDay.get(d.date) ?? []).reduce((m, s) => m + rideMinutesOf(s, rules), 0), 0);
    const { maxWeeklyMinutes } = rulesOn(rules, lastDay);
    if (bound > maxWeeklyMinutes && !emp.azgExempt) {
      w.violations.push(v('WEEKLY_MAX_EXCEEDED', 'error', lastDay, `Wochenarbeitszeit ${formatMinutes(bound)} h überschreitet ${formatMinutes(maxWeeklyMinutes)} h.`, bound < w.workedMinutes ? 'AZG §§ 9 Abs 1, 20b' : 'AZG § 9 Abs 1', { minutes: bound - maxWeeklyMinutes }));
    }
    // in a week with a change of contract, the hours of both contracts together are the week's
    // a contract that begins on a free day or after somebody left has no part in the week yet
    const inUse = w.days.filter((d) => isEmployed(emp, d.date) && (d.workedMinutes > 0 || dailyTargetMinutes(contractOn(emp, d.date), d.weekday) > 0));
    const perDay = (c: Employment, weekday: number) => (c.workDays.includes(weekday) ? c.weeklyMinutes / c.workDays.length : 0);
    const byPlan = (d: DayResult) => contractOn(emp, d.date).targetMode === 'plan';
    // a roster tells which hours are due, but not how many are agreed: beyond the contract they are extra hours
    const agreed = (d: DayResult) => (!byPlan(d) ? contractByDay.get(d.date)!.target : isEmployed(emp, d.date) ? perDay(contractOn(emp, d.date), d.weekday) * (1 - contractByDay.get(d.date)!.unpaid) : 0);
    // somebody who starts or leaves within a week of the roster works as many days of the contract as fit into the rest of it, on whichever days
    const there = w.days.filter((d) => isEmployed(emp, d.date));
    const partly = there.length < w.days.length && there.some(byPlan) && there.every((d) => byPlan(d) && contractOn(emp, d.date).workDays.length > 0) ? contractOn(emp, there[there.length - 1].date) : null;
    const agreedHours = Math.round(partly ? (Math.max(0, Math.min(there.length, partly.workDays.length) - there.reduce((n, d) => n + contractByDay.get(d.date)!.unpaid, 0)) * partly.weeklyMinutes) / partly.workDays.length : w.days.reduce((s, d) => s + agreed(d), 0));
    const weeklyContract = agreedHours || (w.days.some((d) => byPlan(d) && isEmployed(emp, d.date)) ? 0 : contractOn(emp, lastDay).weeklyMinutes);
    const unplanned = (d: DayResult) => byPlan(d) && !input.plannedMinutes?.[d.date];
    const targetOn = (which: (d: DayResult) => boolean) => w.days.reduce((s, d) => s + (which(d) ? contractByDay.get(d.date)!.target : 0), 0);
    const shiftHours = targetOn((d) => !unplanned(d));
    const totalOT = dailyOT + w.overtimeMinutes;
    /** Hours done without overtime. Days off count as if they had been worked, so a week with a holiday gives the same extra hours as one without. */
    const doneIn = (days: DayResult[], overtime: number) => {
      const off = (which: (d: DayResult) => boolean) => days.reduce((s, d) => s + (which(d) ? contractByDay.get(d.date)!.off : 0), 0);
      const done = Math.max(0, days.reduce((s, d) => s + d.workedMinutes, 0) - overtime) + off((d) => !unplanned(d)) - days.reduce((s, d) => s + (d.holidayPaidMinutes ?? 0), 0);
      // days off without a shift stand for what the roster left open of the contract, never for more; extra hours done on other days do not use it up
      return done + Math.min(off(unplanned), Math.max(0, weeklyContract - shiftHours));
    };
    const nonOT = doneIn(w.days, totalOT);
    if (emp.recordsTime !== false && w.days.some(byPlan)) {
      // days off without a shift only fill up what the contract still has open
      const due = shiftHours + Math.min(targetOn(unplanned), Math.max(0, weeklyContract - shiftHours));
      const plannedOT = (days: DayResult[]) => days.reduce((s, d) => s + plannedOver(d), 0) + plannedWeekly(w);
      const inAccount = w.days.filter((d) => !d.beforeAccount);
      const held = Math.max(0, inAccount.reduce((s, d) => s + contractByDay.get(d.date)!.target, 0) - (inAccount.length < w.days.length ? plannedOT(inAccount) : 0));
      // overtime that was planned but not worked is no debt either, also where the week as a whole stays below the contract
      const missed = (days: DayResult[]) => (settling ? days.reduce((s, d) => s + longDay(d) - plannedOver(d), 0) : 0);
      const over = Math.min(held, Math.max(missed(w.days), due - plannedOT(w.days) - weeklyContract));
      // while the week is running, what its days so far had to bring beyond the contract
      const past = w.days.filter((d) => d.date < today);
      const toDate = closingDay(w) < today ? over : Math.min(over, Math.max(missed(past), past.reduce((s, d) => s + contractByDay.get(d.date)!.target - plannedOver(d), 0) - weeklyContract));
      let level: number;
      let soFar = closingDay(w) < today ? Infinity : toDate;
      if (settling) {
        // overtime is settled for itself, also when it was planned and not worked: it makes up for nothing
        const [daily, normal] = w.days.reduce(([o, n], d) => {
          const [target, limit] = [contractByDay.get(d.date)!.target, dailyLimit(d.date)];
          return [o + Math.max(0, target - limit), n + Math.min(target, limit)];
        }, [0, 0]);
        level = Math.min(over, Math.max(0, due - daily - Math.max(0, normal - weeklyLimit(lastDay)) - weeklyContract));
      } else {
        let open = Math.max(0, due - weeklyContract);
        const keep = (key: string, minutes: number) => {
          plannedKept.set(key, Math.min(minutes, open));
          open -= Math.min(minutes, open);
        };
        for (const d of w.days) keep(d.date, plannedOver(d));
        keep(w.isoWeek, plannedWeekly(w));
        const keptOn = (days: DayResult[]) => days.reduce((s, d) => s + (d.date >= from && d.date <= to && !d.beforeAccount ? plannedKept.get(d.date)! : 0), 0);
        level = over + keptOn(w.days) + plannedKept.get(w.isoWeek)!;
        if (closingDay(w) >= today) soFar = toDate + keptOn(past) + Math.min(plannedKept.get(w.isoWeek)!, Math.max(0, past.reduce((s, d) => s + d.workedMinutes - d.overtimeMinutes, 0) + paidOff(past) - weeklyLimit(lastDay)));
      }
      // a week that is not planned yet, or in which something else explains the missing hours, is no short week
      const whole = closingDay(w) <= today && w.days.some((d) => input.plannedMinutes?.[d.date]) && w.days.every((d) => byPlan(d) && isEmployed(emp, d.date) && !d.beforeAccount && !(d.isHoliday && unplanned(d)) && !contractByDay.get(d.date)!.unpaid);
      rosterByWeek.set(w.isoWeek, { over, toDate, level, levelToDate: Math.min(level, soFar), held: over, short: whole ? Math.max(0, weeklyContract - due) : 0, left: whole ? Math.max(0, weeklyContract - Math.max(due, nonOT)) : 0 });
    }
    if ((inUse.length ? inUse : w.days).some((d) => agreedOn(emp, d.date).weeklyMinutes < rules.fullTimeWeeklyMinutes)) {
      // time off in lieu is time that was moved: hours of another day of the same week stand for it
      const moved = w.days.reduce((s, d) => s + contractByDay.get(d.date)!.timeOff, 0);
      // averaged hours of full-time work are normal ones up to the longer week
      const averaged = averagingWeek(contractOn(emp, lastDay)) > 0 && agreedOn(emp, lastDay).weeklyMinutes >= rules.normalWeeklyMinutes;
      const ma = averaged ? 0 : Math.max(0, Math.min(nonOT - moved, Math.max(rules.fullTimeWeeklyMinutes, readiness(lastDay), averagingWeek(contractOn(emp, lastDay))) + turn(lastDay)) - weeklyContract);
      if (!flexible) mehrarbeitByWeek.set(w.isoWeek, ma);
      contractByWeek.set(w.isoWeek, weeklyContract);
      const difference = differenceIn(w);
      // flexitime has its own period, an all-in salary covers extra hours
      if (input.extraWeeks && !emp.azgExempt && !w.days.some((d) => isEmployed(emp, d.date) && (contractOn(emp, d.date).gleitzeit || contractOn(emp, d.date).allIn)))
        extraByWeek.set(w.isoWeek, {
          // the quarter of § 19d is about the other extra hours only
          extra: ma - difference,
          overtime: totalOT + difference,
          days: w.days.map((d) => {
            const c = contractByDay.get(d.date)!;
            // before the time account starts, a day without a booking may just not have been recorded here
            if (d.beforeAccount && !d.workedMinutes) return { date: d.date, balance: 0, timeOff: c.timeOff };
            return { date: d.date, balance: d.workedMinutes + c.off - c.timeOff - c.target - (d.holidayPaidMinutes ?? 0), timeOff: c.timeOff };
          }),
        });
    }
    const sunday = w.days.find((d) => d.weekday === 7);
    if (sunday && !emp.azgExempt) {
      const found = w.violations.length;
      if (rules.weekendWork) {
        if (!hasWeeklyRest(free, addDays(sunday.date, -6), rules.weeklyRestMinutes, tz, untimed))
          w.violations.push(v('WEEKEND_REST_SHORT', 'warn', sunday.date, `In dieser Woche fehlt eine Ruhezeit von ${formatMinutes(rules.weeklyRestMinutes)} h am Stück mit einem ganzen freien Tag.`, 'ARG § 4'));
      } else {
        // weekend rest: longest time without work within Sat 00:00 .. Mon 24:00
        const [from, to] = [addDays(sunday.date, -1), addDays(sunday.date, 2)].map((d) => new Date(localDateTimeToInstant(d, '00:00', tz)).getTime());
        const longest = longestFree(free, from, to);
        if (longest < rules.weeklyRestMinutes)
          w.violations.push(v('WEEKEND_REST_SHORT', 'warn', sunday.date, `Keine durchgehende Wochenendruhe von ${formatMinutes(rules.weeklyRestMinutes)} h (längste Pause ${formatMinutes(Math.round(longest))} h).`, 'ARG §§ 3, 4'));
      }
      const work = timed.filter((e) => countsAsWork(e, rules)).map((e) => ({ start: e.startAt!, end: e.endAt!, minutes: entryNetMinutes(e, rules) }));
      const instead = w.violations.length > found ? workBefore(work, addDays(sunday.date, 1), rules.weeklyRestMinutes, tz) : 0;
      if (instead) w.violations.push(v('REPLACEMENT_REST', 'info', sunday.date, `Gearbeitet statt Wochenruhe: In der Woche danach stehen ${formatMinutes(instead)} h bezahlte Ersatzruhe zu.`, 'ARG § 6', { minutes: instead }));
    }
  }

  // average over 17 weeks (AZG § 9 Abs 4): only with records for the whole time; vacation and sick leave stay out of it
  const workedByWeek = new Map<ISODate, number>();
  for (const e of ownEntries) if (countsAsWork(e, rules)) workedByWeek.set(weekStart(e.date), (workedByWeek.get(weekStart(e.date)) ?? 0) + entryNetMinutes(e, rules));
  const firstRecord = [...ownEntries.map((e) => e.date), ...absenceByDay.keys()].sort()[0];
  for (const w of weeks.values()) {
    const monday = weekStart(w.days[0].date);
    const first = addDays(monday, -16 * 7);
    if (emp.azgExempt || !firstRecord || firstRecord > addDays(first, 6)) continue;
    let total = w.workedMinutes;
    for (let i = 1; i <= 16; i++) total += workedByWeek.get(addDays(monday, -7 * i)) ?? 0;
    const absentByWeek = new Map<ISODate, number>(); // share of each week, never more than the whole
    for (const d of eachDay(first, addDays(monday, 6))) {
      const day = absenceByDay.has(d) ? workdayOf(d, emp, holidays, absenceByDay, input.plannedMinutes) : null;
      for (const a of day?.baseMinutes ? day.absences : []) if (a.type === 'vacation' || a.type === 'sick') absentByWeek.set(weekStart(d), Math.min(1, (absentByWeek.get(weekStart(d)) ?? 0) + a.portion / contractOn(emp, d).workDays.length));
    }
    const absent = Array.from(absentByWeek.values()).reduce((s, x) => s + x, 0);
    const avg = absent < 16 ? total / (17 - absent) : 0;
    if (avg > rules.avgWeeklyMinutes17w) {
      w.violations.push(v('AVG_17W_EXCEEDED', 'warn', addDays(monday, 6), `Durchschnittliche Wochenarbeitszeit ${formatMinutes(Math.round(avg))} h über 17 Wochen überschreitet ${formatMinutes(rules.avgWeeklyMinutes17w)} h.`, 'AZG § 9 Abs 4'));
    }
  }

  // ---- under 18: other limits take the place of those above
  if (emp.birthDate && ordered.some((d) => isYouth(emp, d.date))) {
    for (const d of ordered) if (isYouth(emp, d.date)) d.violations = d.violations.filter((x) => !isForAdults(x));
    for (const w of weeks.values()) w.violations = w.violations.filter((x) => !isYouth(emp, x.date) || !isForAdults(x));
    // a day at vocational school counts for the week also when it is none of the working days; within a longer course those days count as it is
    const training = (d: ISODate, day = 1) => (absenceByDay.get(d) ?? []).reduce((sum, a) => sum + (a.type === 'training' ? (a.minutes ?? a.portion * day) : 0), 0);
    const schoolOn = (d: ISODate) => {
      const own = contractByDay.get(d)?.school ?? 0;
      if (own || !training(d) || isoWeekday(d) > 5 || holidays.has(d) || !isEmployed(emp, d)) return own;
      for (const way of [-1, 1]) for (let x = addDays(d, way); training(x) && weekStart(x) === weekStart(d); x = addDays(x, way)) if (contractByDay.get(x)?.school) return 0;
      const c = contractOn(emp, d);
      return Math.round(Math.min(480, training(d, Math.min(480, c.weeklyMinutes / Math.max(1, c.workDays.length)))));
    };
    const found = youthFindings(
      emp,
      rules,
      tz,
      Array.from(shiftsByDay.values()).flat(),
      timed.filter((e) => countsAsWork(e, rules)),
      Array.from(weeks.values(), (w) => ({ days: w.days.map((d) => ({ date: d.date, workedMinutes: d.workedMinutes, contractMinutes: dailyTargetMinutes(contractOn(emp, d.date), d.weekday), schoolMinutes: schoolOn(d.date) })) })),
      (d) => !!holidays.get(d)?.statutory,
    );
    for (const x of found.days) dayResults.get(x.date)?.violations.push(x);
    for (const x of found.weeks) weeks.get(isoWeekKey(x.date))!.violations.push(x);
  }

  // ---- on-call time: days in a month and weekly rests (told on the first day too many)
  if (!emp.azgExempt) {
    const oncall = ownEntries.filter((e) => e.type === 'oncall' && (e.endAt || e.durationMinutes) && e.date <= to);
    const first = rules.oncallByQuarter ? `${addDays(from, -45).slice(0, 7)}-01` : from; // the month before last
    const onDays = [...new Set(oncall.map((e) => e.date))].filter((d) => d >= first).sort();
    const most = rules.oncallByQuarter ? 30 : 10;
    const over = onDays.slice(most).find((d) => d >= from);
    if (over) {
      const message = rules.oncallByQuarter ? `Rufbereitschaft an ${onDays.length} Tagen in drei Monaten, erlaubt sind ${most}.` : `Rufbereitschaft an ${onDays.length} Tagen im Monat, erlaubt sind ${most}.`;
      dayResults.get(over)!.violations.push(v('ONCALL_DAYS', 'warn', over, message, 'AZG § 20a Abs 1'));
    }
    const sundays = [...new Set(oncall.flatMap((e) => (e.startAt ? minutesByDay(e, Infinity, tz).map(([d]) => d) : [e.date])))].filter((d) => isoWeekday(d) === 7 && d >= from && d <= to).sort();
    if (sundays[2]) dayResults.get(sundays[2])!.violations.push(v('ONCALL_REST', 'warn', sundays[2], `Rufbereitschaft in ${sundays.length} Wochenruhen des Monats, erlaubt sind 2.`, 'ARG § 6a'));
  }

  // ---- aggregate month
  const days = ordered.filter((d) => compareISODate(d.date, from) >= 0 && compareISODate(d.date, to) <= 0);
  const monthWeeks = Array.from(weeks.values()).filter((w) => w.days.some((d) => compareISODate(d.date, from) >= 0 && compareISODate(d.date, to) <= 0));
  const sum = (f: (d: DayResult) => number) => days.reduce((s, d) => s + f(d), 0);
  const targetMinutes = sum((d) => d.targetMinutes);
  const workedMinutes = sum((d) => d.workedMinutes);
  const creditMinutes = sum((d) => d.creditMinutes);
  const timeCompMinutes = sum((d) => d.timeCompMinutes);
  const dailyOT = sum((d) => d.overtimeMinutes);
  const closingWeeks = monthWeeks.filter((w) => closingDay(w) >= from && closingDay(w) <= to);
  // A roster that plans one week longer and another one shorter spreads the hours of the contract (§ 19d Abs 2 AZG): no
  // extra hours, as long as the short week was not worked longer after all. Which week comes first makes no difference.
  const rosters = closingWeeks.flatMap((w) => rosterByWeek.get(w.isoWeek) ?? []);
  const total = (k: 'over' | 'toDate' | 'level' | 'short' | 'left') => rosters.reduce((n, r) => n + r[k], 0);
  const even = Math.min(total('level'), total('short'));
  const plannedExtra = (w: { isoWeek: string }) => Math.min(mehrarbeitByWeek.get(w.isoWeek) ?? 0, rosterByWeek.get(w.isoWeek)?.over ?? 0);
  const spread = { level: even, short: even, extra: Math.min(even, total('left'), closingWeeks.reduce((n, w) => n + plannedExtra(w), 0)) };
  for (const w of closingWeeks) {
    const r = rosterByWeek.get(w.isoWeek);
    if (!r) continue;
    const fewer = Math.min(spread.extra, plannedExtra(w));
    spread.extra -= fewer;
    const before = differenceIn(w);
    if (fewer) mehrarbeitByWeek.set(w.isoWeek, mehrarbeitByWeek.get(w.isoWeek)! - fewer);
    const fewerDifference = before - differenceIn(w);
    r.held -= fewer;
    const [less, longer] = [Math.min(spread.level, r.level), Math.min(spread.short, r.short)];
    spread.level -= less;
    spread.short -= longer;
    r.over -= less;
    r.toDate -= Math.min(less, r.levelToDate);
    r.short -= longer;
    const x = extraByWeek.get(w.isoWeek);
    if (!x) continue;
    x.extra -= fewer - fewerDifference;
    x.overtime -= fewerDifference;
    // the quarter looks at the hours of the contract, the target follows the roster
    const planned = [...x.days].reverse().filter((d) => input.plannedMinutes?.[d.date]);
    const day = planned.find((d) => d.date < today) ?? planned[0] ?? x.days[x.days.length - 1];
    day.balance += r.toDate - r.short + w.days.reduce((n, d) => n + plannedOver(d), 0) + plannedWeekly(w);
  }
  // without a rule for overtime it stays in the account, also when the roster had planned it
  const byRoster = (d: DayResult) => !settling && !d.beforeAccount && contractOn(emp, d.date).targetMode === 'plan';
  const plannedDaily = (upTo: ISODate) => sum((d) => (byRoster(d) && d.date < upTo ? (plannedKept.get(d.date) ?? 0) : 0));
  const plannedWeeks = (upTo: ISODate) =>
    closingWeeks.reduce((n, w) => {
      const own = w.days.filter((d) => byRoster(d) && d.date < upTo);
      const normal = (days: DayResult[]) => days.reduce((s, d) => s + d.workedMinutes - d.overtimeMinutes, 0);
      const past = w.days.filter((d) => d.date < upTo);
      return n + Math.min(plannedKept.get(w.isoWeek) ?? 0, normal(own), Math.max(0, normal(past) + paidOff(past) - weeklyLimit(w.days[w.days.length - 1].date)));
    }, 0);
  // nobody owes more than the contract: what the roster asks for beyond it is no target
  const far = addDays(windowTo, 1);
  const rosterOverMinutes = total('over') + plannedDaily(far) + plannedWeeks(far);
  const rosterOverToDate = total('toDate') + plannedDaily(today) + plannedWeeks(today);
  const weeklyOT = closingWeeks.reduce((s, w) => s + w.overtimeMinutes, 0);
  const mehrarbeit = closingWeeks.reduce((s, w) => s + (mehrarbeitByWeek.get(w.isoWeek) ?? 0), 0);
  const differenceHours = closingWeeks.reduce((s, w) => s + differenceIn(w), 0);
  const overtimeMinutes = dailyOT + weeklyOT;
  const nightMinutes = sum((d) => d.nightMinutes);
  const sundayMinutes = sum((d) => specialMinutes.get(d.date)?.sunday ?? 0);
  const holidayMinutes = sum((d) => specialMinutes.get(d.date)?.holiday ?? 0);
  const holidayPaidMinutes = sum((d) => d.holidayPaidMinutes ?? 0);
  const premiumOn = (d: DayResult) => (shiftsByDay.get(d.date) ?? []).reduce((s, x) => s + premiumMinutes(x, 0, dailyOvertime(x)), 0);
  const dailyPremium = sum(premiumOn);
  const overtime100 = Math.min(overtimeMinutes, dailyPremium + closingWeeks.reduce((s, w) => s + weeklyPremium(w), 0));

  const absenceDays = Object.fromEntries(ABSENCE_TYPES.map((t) => [t, 0])) as Record<AbsenceType, number>;
  let holidayDays = 0;
  let remoteOnlyDays = 0;
  let workedDays = 0;
  let oncallDays = 0;
  let badWeatherMinutes = 0;
  const byProject: Record<string, number> = {};
  const byLocation: Partial<Record<EntryLocation, number>> = {};
  for (const d of days) {
    if (d.isWorkDay) for (const a of absencesOf(d)) absenceDays[a.type] += a.portion;
    if (d.isWorkDay) for (const a of absencesOf(d)) if (a.type === 'bad_weather') badWeatherMinutes += a.minutes ?? 0;
    if (d.isHoliday && d.isWorkDay) holidayDays += d.holidayFactor;
    if (d.oncallMinutes > 0) oncallDays++;
    if (d.workedMinutes > 0) {
      workedDays++;
      const locs = Object.keys(d.locations);
      if (locs.length === 1 && locs[0] === 'remote') remoteOnlyDays++;
    }
    for (const [k, m] of Object.entries(d.projects)) byProject[k] = (byProject[k] ?? 0) + m;
    for (const [k, m] of Object.entries(d.locations)) byLocation[k as EntryLocation] = (byLocation[k as EntryLocation] ?? 0) + (m ?? 0);
  }
  // hours off are parts of a day with many decimals
  for (const t of ABSENCE_TYPES) absenceDays[t] = Math.round(absenceDays[t] * 100) / 100;

  const overtime50 = Math.max(0, overtimeMinutes - overtime100);
  /** The overtime day by day and week by week, with what decides about it. The hours of 100 % add up to those of the month. */
  function overtimeParts(): OvertimePart[] {
    let premiumLeft = overtime100;
    const part = (minutes: number, premium: number, extra: number, date: ISODate, before: boolean, planned: number): OvertimePart => {
      const ot100 = Math.min(minutes, premium, premiumLeft);
      premiumLeft -= ot100;
      return { ot50: minutes - ot100, ot100, extra, allIn: contractOn(emp, date).allIn, before, planned: Math.min(planned, minutes + extra) };
    };
    const found = days.filter((d) => d.overtimeMinutes > 0).map((d) => part(d.overtimeMinutes, premiumOn(d), 0, d.date, !!d.beforeAccount, plannedOver(d)));
    for (const w of closingWeeks) {
      const extra = mehrarbeitByWeek.get(w.isoWeek) ?? 0;
      if (!(w.overtimeMinutes + extra)) continue;
      const premium = weeklyPremium(w);
      const planned = plannedWeekly(w);
      const inAccount = w.days.filter((d) => !d.beforeAccount);
      if (inAccount.length < w.days.length) {
        // the account began in this week: it holds what its own days brought beyond their target
        const held = Math.max(0, (rosterByWeek.get(w.isoWeek)?.held ?? 0) + inAccount.reduce((n, d) => n + balanceOf(d) + d.timeCompMinutes - (d.overtimeMinutes - plannedOver(d)), 0));
        // overtime comes at the end of a week: what of it the roster had planned was worked on these days
        const own = Math.min(planned, inAccount.reduce((n, d) => n + d.workedMinutes - d.overtimeMinutes, 0));
        const ot = Math.min(w.overtimeMinutes, held + own);
        const more = Math.min(extra, held - (ot - own));
        found.push(part(ot, premium, more, closingDay(w), false, own), part(w.overtimeMinutes - ot, Math.max(0, premium - ot), extra - more, closingDay(w), true, 0));
      } else {
        found.push(part(w.overtimeMinutes, premium, extra, closingDay(w), false, planned));
      }
    }
    // what the split per week could not place
    for (const p of found) {
      const more = Math.min(p.ot50, premiumLeft);
      p.ot50 -= more;
      p.ot100 += more;
      premiumLeft -= more;
    }
    return found.filter((p) => sizeOf(p) > 0);
  }
  const parts = overtimeParts();
  const settlement = settling && settle({ rules: settling, allIn: contractOn(emp, to).allIn, own: emp.overtimeRule, parts, decision: input.decision });
  // the contract changed from or to all-in in this month: only its own days are covered by the salary
  const allInParts = new Set(contractsBetween(emp, from, to).map((c) => c.contract.allIn)).size > 1 ? parts.filter((p) => p.allIn) : null;
  const allInOvertime = allInParts && { ot50: allInParts.reduce((n, p) => n + p.ot50, 0), ot100: allInParts.reduce((n, p) => n + p.ot100, 0), extra: allInParts.reduce((n, p) => n + p.extra, 0), ...(differenceHours && { difference: closingWeeks.reduce((n, w) => n + (contractOn(emp, closingDay(w)).allIn ? differenceIn(w) : 0), 0) }) };
  const bookings = input.bookings?.length ? input.bookings : undefined;
  const balanceEndMinutes = input.balanceStartMinutes + sum(balanceOf) + rosterOverMinutes + (settlement?.balance ?? 0) + bookedMinutes({ bookings });

  // ---- flexitime: what the period may hand on, told once its last day is over
  const flex = to < today ? flexLimits(rules, emp, year, month) : null;
  if (flex?.end === to) {
    const carry = (message: string) => days[days.length - 1].violations.push(v('FLEX_CARRY', 'warn', to, message, 'AZG § 4b Abs 3'));
    if (flex.credit !== null && balanceEndMinutes > flex.credit) carry(`Ende der Gleitzeitperiode: Guthaben ${formatMinutes(balanceEndMinutes)} h, übertragbar sind ${formatMinutes(flex.credit)} h.`);
    if (flex.debt !== null && -balanceEndMinutes > flex.debt) carry(`Ende der Gleitzeitperiode: Zeitschuld ${formatMinutes(-balanceEndMinutes)} h, übertragbar sind ${formatMinutes(flex.debt)} h.`);
  }
  if (to < today && averagingEnd(rules, emp, year, month) === to && balanceEndMinutes) {
    const rest = formatMinutes(Math.abs(balanceEndMinutes));
    days[days.length - 1].violations.push(v('FLEX_AVERAGE', 'warn', to, balanceEndMinutes > 0 ? `Ende der Durchrechnung: Guthaben ${rest} h. Was der Kollektivvertrag nicht weiter übertragen lässt, sind Überstunden.` : `Ende der Durchrechnung: ${rest} h zu wenig gearbeitet. Ob sie übertragen werden, sagt der Kollektivvertrag.`, 'AZG § 4 Abs 6, 7'));
  }

  const violations = [...days.flatMap((d) => d.violations), ...monthWeeks.flatMap((w) => w.violations.filter((x) => compareISODate(x.date, from) >= 0 && compareISODate(x.date, to) <= 0))].sort((a, b) => compareISODate(a.date, b.date));

  return {
    userId,
    year,
    month,
    from,
    to,
    days,
    weeks: monthWeeks.map(({ days: _d, ...w }) => w),
    targetMinutes,
    workedMinutes,
    travelMinutes: sum((d) => d.travelMinutes),
    ...(sum((d) => d.rideMinutes ?? 0) ? { rideMinutes: sum((d) => d.rideMinutes ?? 0) } : {}),
    oncallMinutes: sum((d) => d.oncallMinutes),
    creditMinutes,
    timeCompMinutes,
    balanceStartMinutes: input.balanceStartMinutes,
    balanceEndMinutes,
    overtimeMinutes,
    mehrarbeitMinutes: mehrarbeit,
    ...(differenceHours && { differenceMinutes: differenceHours }),
    overtime100Minutes: overtime100,
    overtime50Minutes: overtime50,
    nightMinutes,
    sundayMinutes,
    holidayMinutes,
    ...(holidayPaidMinutes ? { holidayPaidMinutes } : {}),
    absenceDays,
    ...(badWeatherMinutes ? { badWeatherMinutes } : {}),
    holidayDays,
    remoteOnlyDays,
    workedDays,
    oncallDays,
    ...(rosterOverMinutes ? { rosterOverMinutes } : {}),
    ...(rosterOverToDate !== rosterOverMinutes ? { rosterOverToDate } : {}),
    ...(settlement ? { settlement } : {}),
    ...(allInOvertime ? { allInOvertime } : {}),
    ...(bookings ? { bookings } : {}),
    byProject,
    byLocation,
    violations,
    errorCount: violations.filter((x) => x.severity === 'error').length,
    warnCount: violations.filter((x) => x.severity === 'warn').length,
    ...(input.extraWeeks ? { extraWeeks: closingWeeks.flatMap((w) => extraByWeek.get(w.isoWeek) ?? []) } : {}),
  };
}

/** Whether a driver may rest for nine hours only after the last of these tours: in two parts, or because there is one of the three left. */
function shortRestLeft(tours: Leg[], daily: number): boolean {
  const parted = (t: Leg) => longestPause(t.all) >= REST_PART_MINUTES;
  if (!tours.length || parted(tours[tours.length - 1])) return true;
  let used = 0;
  // from the latest tour back to the last weekly rest
  for (let i = tours.length - 1; i > 0; i--) {
    const rest = minutesBetween(tours[i - 1].end, tours[i].start);
    if (rest >= SHORT_WEEKLY_REST_MINUTES) break;
    if (rest >= DRIVER_REST_MINUTES && rest < daily && !parted(tours[i - 1])) used++;
  }
  return used < SHORT_RESTS;
}

/**
 * Until when somebody who has just stopped has to rest, if that is later than the next start: the next planned shift, or the
 * time of day at which the person usually begins. null when there is nothing to say.
 */
export function restingUntil(entries: TimeEntry[], emp: Employment, rules: OrgRules, planned: Record<ISODate, number> | undefined, now: ISOInstant, nextShift: ISOInstant | null): ISOInstant | null {
  const calledOut = callOuts(entries, planned);
  const work = entries.filter((e) => countsAsWork(e, rules) && e.startAt && e.endAt && e.endAt <= now);
  const regular = work.filter((e) => !calledOut(e));
  const end = work.reduce((m, e) => (e.endAt! > m ? e.endAt! : m), '');
  if (!end || emp.azgExempt) return null;
  const later = (from: ISOInstant, minutes: number) => new Date(new Date(from).getTime() + minutes * 60_000).toISOString();
  const last = work.find((e) => e.endAt === end)!;
  const day = regular.filter((e) => e.date === last.date).sort((a, b) => a.startAt!.localeCompare(b.startAt!));
  const youth = isYouth(emp, last.date);
  const daily = youth ? youthRestMinutes(emp, last.date) : isDriver(emp) ? (shortRestLeft(groupShifts(regular, rules, () => true, fullRest(rules)).shifts.flatMap(legsOf), fullRest(rules)) ? DRIVER_REST_MINUTES : fullRest(rules)) : emp.splitRest && longestPause(day) >= SPLIT_BREAK_MINUTES ? SPLIT_REST_MINUTES : rules.minDailyRestMinutes;
  let until = later(end, daily);
  if (calledOut(last) && !youth) {
    // the rest may be interrupted once eight hours of it are at a stretch (§ 20a AZG), and goes on from the end of the regular day
    const before = regular.reduce((m, e) => (e.endAt! > m ? e.endAt! : m), '');
    let [at, whole] = [before, false];
    for (const e of work.filter((x) => x.startAt! >= before).sort((a, b) => a.startAt!.localeCompare(b.startAt!))) {
      whole ||= !at || minutesBetween(at, e.startAt!) >= CALL_OUT_REST_MINUTES;
      if (e.endAt! > at) at = e.endAt!;
    }
    const stretch = whole ? end : later(end, CALL_OUT_REST_MINUTES);
    const all = before ? later(before, isDriver(emp) ? fullRest(rules) : rules.minDailyRestMinutes) : end;
    until = all > stretch ? all : stretch;
  }
  const usual = regular.map((e) => zonedParts(e.startAt!, rules.timeZone)).reduce((m, p) => Math.min(m, p.hour * 60 + p.minute), 1440);
  const clock = usual === 1440 ? '07:00' : `${String(Math.floor(usual / 60)).padStart(2, '0')}:${String(usual % 60).padStart(2, '0')}`;
  const today = toISODate(end, rules.timeZone);
  const workDays = [...eachDay(today, addDays(today, 7))].filter((d) => contractOn(emp, d).workDays.includes(isoWeekday(d)));
  const next = nextShift ?? workDays.map((d) => localDateTimeToInstant(d, clock, rules.timeZone)).find((x) => x > end);
  return until > now && next && until > next ? until : null;
}

/** Quick live check for the running day (used by the timer UI): returns advisory hints. `rules` are those of the day, see `rulesOn`. */
export function liveHints(workedTodayMinutes: number, breakTodayMinutes: number, rules: OrgRules, gleitzeit: boolean, youth?: { longestBreakMinutes: number }, agreedMinutes = 0, rideMinutes = 0, driver = false, free = false): string[] {
  const hints: string[] = [];
  if (youth) {
    if (workedTodayMinutes > 270 && youth.longestBreakMinutes < 30 && !rules.fixedBreakAgreement) hints.push('Pause fällig: Unter 18 ist bei mehr als 4:30 h Arbeit eine Pause von mindestens 30 Minuten am Stück nötig, spätestens nach 6 h (KJBG § 15).');
    if (workedTodayMinutes > 480) hints.push(`Du hast heute schon ${formatMinutes(workedTodayMinutes)} h gearbeitet. Unter 18 sind höchstens 8 h am Tag die Regel (KJBG § 11).`);
    return hints;
  }
  if (workedTodayMinutes > rules.breakAfterMinutes && breakTodayMinutes < rules.minBreakMinutes && !rules.fixedBreakAgreement) {
    hints.push(`Pause fällig: nach 6 Stunden sind mindestens ${rules.minBreakMinutes} Minuten Ruhepause vorgesehen (AZG § 11).`);
  } else if (breakTodayMinutes < breakNeeded(workedTodayMinutes, driver, rules) && !rules.fixedBreakAgreement && workedTodayMinutes > 540) {
    hints.push(`Pause fällig: Wer lenkt, braucht bei mehr als 9 Stunden Arbeit mindestens ${breakNeeded(workedTodayMinutes, driver, rules)} Minuten Ruhepause (AZG § 13c).`);
  }
  const threshold = Math.max(rules.overtimeThresholdDailyMinutes, gleitzeit ? 600 : agreedMinutes);
  if (workedTodayMinutes > threshold && !free) hints.push(`Du bist über der Normalarbeitszeit (${formatMinutes(threshold)} h) – ab jetzt zählen Überstunden.`);
  const bound = workedTodayMinutes - rideMinutes; // travel without driving has no such limit
  if (rules.farm) {
    const most = formatMinutes(rules.maxDailyMinutes);
    if (bound > rules.maxDailyMinutes) hints.push(`Höchstgrenze von ${most} h überschritten – bitte Arbeit beenden und Vorgesetzte informieren (LAG 2021 § 160).`);
    else if (bound > rules.maxDailyMinutes - 30) hints.push(`Achtung: in weniger als 30 Minuten ist die Höchstgrenze von ${most} h erreicht (LAG 2021 § 160).`);
    return hints;
  }
  if (bound > rules.maxDailyMinutes - 30 && bound <= rules.maxDailyMinutes) hints.push('Achtung: in weniger als 30 Minuten ist die gesetzliche Höchstgrenze von 12 Stunden erreicht (AZG § 9).');
  if (bound > rules.maxDailyMinutes) hints.push('Höchstgrenze von 12 Stunden überschritten – bitte Arbeit beenden und Vorgesetzte informieren (AZG § 9).');
  return hints;
}

/** With a free contract there is nothing to say about a target or an account, unless hours from before are still in it. */
export const onlyHours = (emp: Pick<Employment, 'freelance'>, s: Pick<PeriodSummary, 'balanceStartMinutes' | 'balanceEndMinutes' | 'bookings'>): boolean => !!emp.freelance && !s.balanceStartMinutes && !s.balanceEndMinutes && !s.bookings?.length;
