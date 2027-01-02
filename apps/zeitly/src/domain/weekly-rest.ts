import { addDays, localDateTimeToInstant, toISODate, weekStart } from './time';
import type { ISODate, TimeEntry } from './types';

const HOUR = 3_600_000;

/** Time without work between bookings, before the first and after the last of them. */
export function freeTimes(timed: Array<Pick<TimeEntry, 'startAt' | 'endAt'>>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let cursor = -Infinity;
  for (const [start, end] of timed.map((e) => [new Date(e.startAt!).getTime(), new Date(e.endAt!).getTime()]).sort((a, b) => a[0] - b[0])) {
    if (start > cursor) out.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  return [...out, [cursor, Infinity]];
}

/**
 * Whether somebody who may work on weekends has the weekly rest (ARG § 4): so many minutes without a break, a whole
 * calendar day of that week included. Each rest counts for one week, unless it is long enough for two: from the first
 * booking on, every week takes the earliest one that is left. `untimed` are days worked without a start and an end.
 */
export function hasWeeklyRest(free: Array<[number, number]>, monday: ISODate, minutes: number, timeZone: string, untimed: ReadonlySet<ISODate> = new Set()): boolean {
  const at = (day: ISODate) => new Date(localDateTimeToInstant(day, '00:00', timeZone)).getTime();
  const long = free.filter(([from, to]) => to - from >= minutes * 60_000).map((rest) => ({ rest, left: Math.floor((rest[1] - rest[0]) / (minutes * 60_000)) }));
  if (free[0][1] === Infinity && !untimed.size) return true; // no booking at all
  const first = weekStart(toISODate(new Date(Math.min(free[0][1], at(monday))), timeZone));
  for (let week = first; ; week = addDays(week, 7)) {
    const days = Array.from({ length: 7 }, (_, i) => addDays(week, i)).filter((d) => !untimed.has(d));
    const own = long.find(({ rest, left }) => left > 0 && days.some((d) => rest[0] <= at(d) && rest[1] >= at(addDays(d, 1))));
    if (own) own.left--;
    if (week >= monday) return !!own;
  }
}

/** The longest rest that touches a time span, cut to it. */
export function longestFree(free: Array<[number, number]>, from: number, to: number): number {
  return Math.max(0, ...free.map(([a, b]) => Math.min(b, to) - Math.max(a, from))) / HOUR * 60;
}

/**
 * Replacement rest for a week without its rest (ARG § 6): the work in the last 36 hours before the next week's work
 * begins. 0 while that is not known.
 */
export function workBefore(work: Array<{ start: string; end: string; minutes: number }>, monday: ISODate, minutes: number, timeZone: string): number {
  const week = localDateTimeToInstant(monday, '00:00', timeZone);
  const next = work.map((e) => e.start).filter((s) => s >= week).sort()[0];
  if (!next) return 0;
  const to = new Date(next).getTime();
  const from = to - minutes * 60_000;
  return Math.round(
    work.reduce((n, e) => {
      const [a, b] = [new Date(e.start).getTime(), new Date(e.end).getTime()];
      return b > a ? n + (e.minutes * Math.max(0, Math.min(b, to) - Math.max(a, from))) / (b - a) : n;
    }, 0),
  );
}
