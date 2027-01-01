import { needsTime } from './open-points';
import { isoWeekKey } from './time';
import type { AbsenceType, DayResult, ISODate, ISOInstant } from './types';

/**
 * late = somebody who uses the clock has not started a published shift;
 * planned = the shift goes on, but the person enters times later or takes over the plan, so nobody can tell.
 */
export type TodayState = 'late' | 'working' | 'planned' | 'expected' | 'away' | 'done' | 'open' | 'off';

export interface TodayInput {
  /** HH:MM now, in the company's time zone */
  now: string;
  day: Pick<DayResult, 'targetMinutes' | 'creditMinutes' | 'timeCompMinutes' | 'absences' | 'absenceType' | 'absencePortion'> | undefined;
  /** the person usually clocks in */
  usesClock: boolean;
  /** the published shifts of the day */
  shifts: Array<{ start: string; end: string }>;
  clock: { startedAt: ISOInstant; onBreak: boolean } | null;
  /** bookings of the day; `end` is empty when only a duration was entered */
  entries: Array<{ end: string | null }>;
  /** an absence for today that nobody has decided yet */
  requested?: { type: AbsenceType; halfDay: boolean };
}

const GRACE = 15;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** What a person is doing today, with the shift that matters now. Pure function. */
export function todayState({ now, day, usesClock, shifts, clock, entries, requested }: TodayInput): { state: TodayState; shift?: { start: string; end: string } } {
  if (clock) return { state: 'working' };
  const portions = (day?.absences ?? (day?.absenceType ? [{ portion: day.absencePortion ?? 1 }] : [])).reduce((n, a) => n + a.portion, 0);
  if (!entries.length && (portions >= 1 || (requested && !requested.halfDay))) return { state: 'away' };
  const covered = (s: { start: string }) => entries.some((e) => e.end === null || minutes(e.end) > minutes(s.start));
  const open = shifts.filter((s) => !covered(s));
  // with half a day off nobody knows which half, so it is never reported as late
  const half = portions > 0 || !!requested;
  const begun = open.filter((s) => minutes(s.start) + GRACE <= minutes(now)).at(-1);
  if (begun && !half && usesClock) return { state: 'late', shift: begun };
  if (begun && !half && (minutes(begun.end) > minutes(now) || begun.end <= begun.start)) return { state: 'planned', shift: begun };
  const next = open.find((s) => minutes(s.start) + GRACE > minutes(now));
  if (next) return { state: 'expected', shift: next };
  if (begun) return { state: 'open', shift: begun };
  if (entries.length) return { state: 'done' };
  return { state: day && needsTime(day) ? 'open' : 'off' };
}

/**
 * The shift that a clock started now is most likely for: the one going on, also a night shift of the day before, or the
 * next one of today; when all are over, the last of them. Both lists are in the order of the day.
 */
export function shiftAtHand<T extends { endAt: ISOInstant; absent: boolean }>(yesterday: T[], today: T[], now: ISOInstant): T | undefined {
  const ofToday = today.filter((s) => !s.absent);
  return [...yesterday.filter((s) => !s.absent), ...ofToday].find((s) => s.endAt > now) ?? ofToday.at(-1);
}

/** Hours of the calendar week around a day. The days may come from two months: the evaluation of one month ends with it. */
export function weekOfDays(days: Array<Pick<DayResult, 'date' | 'workedMinutes' | 'targetMinutes' | 'creditMinutes'>>, date: ISODate): { workedMinutes: number; targetMinutes: number; creditMinutes: number } {
  const week = days.filter((d) => isoWeekKey(d.date) === isoWeekKey(date));
  const total = (k: 'workedMinutes' | 'targetMinutes' | 'creditMinutes') => week.reduce((n, d) => n + d[k], 0);
  return { workedMinutes: total('workedMinutes'), targetMinutes: total('targetMinutes'), creditMinutes: total('creditMinutes') };
}
