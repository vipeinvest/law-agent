import { addDays, localDateTimeToInstant, minutesBetween, toLocalTime } from './time';
import type { Break, ISOInstant, TimeEntry } from './types';

/** A break as somebody types it: times on the wall. */
export interface BreakTimes {
  start: string;
  end: string;
}

/** Work of a booking in some hours, without the breaks in them; those of which only the length is known cannot be placed. */
export const workedWithin = (e: { startAt: string; endAt: string; breaks?: Break[] | null }, inside: (from: string, to: string) => number): number =>
  Math.max(0, (e.breaks ?? []).reduce((n, b) => n - inside(b.start, b.end), inside(e.startAt, e.endAt)));

export const breakSum = (breaks: Break[]): number => breaks.reduce((sum, b) => sum + Math.max(0, minutesBetween(b.start, b.end)), 0);

const minute = (at: ISOInstant): ISOInstant => new Date(Math.floor(new Date(at).getTime() / 60_000) * 60_000).toISOString();

/** A break the way the clock shows it: from minute to minute, so that times and length say the same. */
export const clockedBreak = (start: ISOInstant, end: ISOInstant): Break => ({ start: minute(start), end: minute(end) });

/** Whether breaks belong to a booking with these times and this length of all breaks. */
export function breaksFit(breaks: Break[], startAt: ISOInstant | null, endAt: ISOInstant | null, breakMinutes: number): boolean {
  return !!startAt && !!endAt && breakSum(breaks) === breakMinutes && breaks.every((b) => b.start >= minute(startAt) && b.end <= endAt);
}

/** What is left of the breaks when the clock ended at `end`; those without a full minute do not count. */
export const breaksUntil = (breaks: Break[], end: ISOInstant): Break[] => breaks.filter((b) => b.start < end).map((b) => (b.end > end ? { ...b, end } : b)).filter((b) => minutesBetween(b.start, b.end) > 0);

/** What is left of the breaks for a clock that goes on from this full minute. */
export const breaksFrom = (breaks: Break[], from: ISOInstant): Break[] => breaks.filter((b) => b.end > from).map((b) => (b.start < from ? { ...b, start: from } : b));

export const breakTimes = (breaks: Break[] | null | undefined, timeZone: string): BreakTimes[] | null => (breaks?.length ? breaks.map((b) => ({ start: toLocalTime(b.start, timeZone), end: toLocalTime(b.end, timeZone) })) : null);

/** The breaks of a booking from the times on the wall, or what is wrong with them. After midnight they belong to the next day. */
export function placeBreaks(times: BreakTimes[], startAt: ISOInstant, endAt: ISOInstant, date: string, timeZone: string): Break[] | { error: string } {
  const instant = (time: string, notBefore: ISOInstant) => {
    const sameDay = localDateTimeToInstant(date, time, timeZone);
    return sameDay >= notBefore ? sameDay : localDateTimeToInstant(addDays(date, 1), time, timeZone);
  };
  /** The next moment that shows this time: 02:20 happens twice when the clocks go back. */
  const endOf = (time: string, start: ISOInstant) => {
    const end = instant(time, start);
    const hourBefore = new Date(new Date(end).getTime() - 3600_000).toISOString();
    return hourBefore > start && toLocalTime(hourBefore, timeZone) === time ? hourBefore : end;
  };
  // a clock that started at 08:00:40 shows 08:00: a break may begin at the minute on the screen
  const first = minute(startAt);
  const placed = times
    .map((t) => {
      const start = instant(t.start, first);
      return { start, end: endOf(t.end, start), label: `${t.start}–${t.end}` };
    })
    .sort((a, b) => a.start.localeCompare(b.start));
  for (const [i, b] of placed.entries()) {
    if (b.end <= b.start) return { error: `Die Pause ${b.label} hat keine Dauer.` };
    if (b.end > endAt) return { error: `Die Pause ${b.label} liegt nicht zwischen Beginn und Ende.` };
    if (i && b.start < placed[i - 1].end) return { error: `Die Pausen ${placed[i - 1].label} und ${b.label} überschneiden sich.` };
  }
  return placed.map(({ start, end }) => ({ start, end }));
}

/** Independent of the order of keys, which the database does not keep. */
export const breakKey = (breaks: Break[] | BreakTimes[] | null | undefined): string => (breaks ?? []).map((b) => `${b.start}–${b.end}`).join(', ');

/** Bookings with a break of which only the length is on record. */
export const breakWithoutTimes = (e: Pick<TimeEntry, 'startAt' | 'breakMinutes' | 'breaks'>): boolean => !!e.startAt && e.breakMinutes > 0 && !e.breaks?.length;
