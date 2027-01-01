import { addDays, toISODate, toLocalTime } from './time';
import type { ISODate } from './types';

/** Minutes from the midnight the day begins with; beyond 1440 it is the next day. */
export interface Laid {
  from: number;
  to: number;
}
const DAY = 1440;
/** A part that begins before this hour may belong to the evening before. */
const NIGHT = 300;
export const minuteOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/**
 * Whether something that begins `from` minutes after midnight goes on from a day that ended at `end`: at night with a
 * longer time in between, e.g. until everything is packed, in the morning only soon after a night of work.
 */
const goesOn = (end: number, from: number): boolean => ((gap) => (from < NIGHT ? gap <= 240 : gap >= 0 && gap <= 90))(from + DAY - end);

/**
 * When the parts of a day were, with the times as somebody writes them down and in whatever order: an evening goes on
 * after midnight, and so does the way home. Work in the morning stays in the morning.
 */
export function layDay(parts: Array<{ start: string; end: string }>): Laid[] {
  const laid = parts.map((p) => ({ from: minuteOf(p.start), to: minuteOf(p.start) + ((minuteOf(p.end) - minuteOf(p.start) + DAY) % DAY) }));
  const sorted = [...laid].sort((a, b) => a.from - b.from);
  let end = Math.max(...laid.map((p) => p.to));
  // at least the last one is the evening itself
  for (const p of sorted.slice(0, -1)) {
    if (!goesOn(end, p.from)) break;
    p.from += DAY;
    p.to += DAY;
    end = Math.max(end, p.to);
  }
  return laid;
}

/** The day each booking of one person belongs to: what goes on after midnight belongs to the evening before. */
export function dayOfWork<T extends { date: ISODate; start_at: string | null; end_at: string | null }>(entries: T[], tz: string): Map<T, ISODate> {
  const out = new Map<T, ISODate>(entries.map((e) => [e, e.date]));
  let day = { date: '', end: 0 };
  for (const e of entries.filter((x) => x.start_at).sort((a, b) => +new Date(a.start_at!) - +new Date(b.start_at!))) {
    const from = minuteOf(toLocalTime(e.start_at!, tz));
    const to = e.end_at ? minuteOf(toLocalTime(e.end_at, tz)) + (toISODate(e.end_at, tz) > e.date ? DAY : 0) : from;
    if (day.date && e.date === addDays(day.date, 1) && goesOn(day.end, from)) {
      out.set(e, day.date);
      day.end = Math.max(day.end, to + DAY);
    } else if (day.date === e.date) day.end = Math.max(day.end, to);
    else day = { date: e.date, end: to };
  }
  return out;
}

/** On how many days somebody has worked since the first of a month, whose night before still counts for itself. */
export function daysWorked(entries: Array<{ date: ISODate; start_at: string | null; end_at: string | null }>, from: ISODate, tz: string): number {
  return new Set([...dayOfWork(entries, tz)].flatMap(([e, date]) => (e.date < from ? [] : [date < from ? e.date : date]))).size;
}
