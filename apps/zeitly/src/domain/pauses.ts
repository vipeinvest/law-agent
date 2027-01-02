import type { ISOInstant, TimeEntry } from './types';
import { minutesBetween } from './time';

type Booking = Pick<TimeEntry, 'startAt' | 'endAt' | 'breakMinutes' | 'breaks'>;

/** The breaks of a shift one by one, in order; without `start` when only the length is on record. */
export function entryPauses(bookings: Booking[]): Array<{ start: ISOInstant | null; minutes: number }> {
  const out: Array<{ start: ISOInstant | null; minutes: number }> = [];
  let end: ISOInstant | null = null;
  for (const e of bookings) {
    if (e.startAt && end && e.startAt > end) out.push({ start: end, minutes: minutesBetween(end, e.startAt) });
    if (e.breaks?.length) out.push(...e.breaks.map((b) => ({ start: b.start, minutes: minutesBetween(b.start, b.end) })));
    else if (e.breakMinutes > 0) out.push({ start: null, minutes: e.breakMinutes });
    if (e.endAt && (!end || e.endAt > end)) end = e.endAt;
  }
  return out;
}

export const longestPause = (bookings: Booking[]): number => Math.max(0, ...entryPauses(bookings).map((p) => p.minutes));
