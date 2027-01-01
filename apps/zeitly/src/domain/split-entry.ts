import { breakSum } from './breaks';
import { minutesBetween } from './time';
import type { Break, ISOInstant } from './types';

export interface Booked {
  startAt: ISOInstant | null;
  endAt: ISOInstant | null;
  breakMinutes: number;
  breaks: Break[] | null;
  durationMinutes: number | null;
}
const MINUTE = 60_000;
const ms = (at: ISOInstant) => new Date(at).getTime();
const iso = (n: number) => new Date(n).toISOString();

/** Work in a booking, to the minute and not rounded. */
export const workOf = (b: Booked): number => (b.startAt && b.endAt ? Math.max(0, minutesBetween(b.startAt, b.endAt) - b.breakMinutes) : Math.max(0, b.durationMinutes ?? 0));

/**
 * Divides a booking: what is left first, then the parts one after the other until its end. Together they have the same
 * work and the same pause. null when the parts are more than there is.
 */
export function splitBooking(b: Booked, parts: number[]): Booked[] | null {
  const left = workOf(b) - parts.reduce((a, n) => a + n, 0);
  if (left < 0 || !parts.length || parts.some((n) => n <= 0)) return null;
  const lengths = left > 0 ? [left, ...parts] : parts;
  if (!b.startAt || !b.endAt) return lengths.map((durationMinutes) => ({ startAt: null, endAt: null, breakMinutes: 0, breaks: null, durationMinutes }));
  const known = (b.breaks ?? []).map((x) => ({ start: ms(x.start), end: ms(x.end) })).sort((x, y) => y.end - x.end);
  // a pause of which only the length is known has to lie in one of them
  const pause = b.breaks?.length ? 0 : b.breakMinutes;
  const longest = left > 0 ? 0 : lengths.indexOf(Math.max(...lengths));
  const out: Booked[] = [];
  let end = ms(b.endAt);
  // from the end on, so that the seconds of a stamp stay in the first one
  for (let i = lengths.length - 1; i >= 0; i--) {
    const inside: Break[] = [];
    let start = ms(b.startAt);
    if (i) {
      start = end - (lengths[i] + (i === longest ? pause : 0)) * MINUTE;
      for (const x of known.filter((k) => k.end <= end)) {
        if (x.end <= start) break;
        inside.unshift({ start: iso(x.start), end: iso(x.end) });
        start -= x.end - x.start;
      }
    } else inside.push(...known.filter((k) => k.end <= end).reverse().map((x) => ({ start: iso(x.start), end: iso(x.end) })));
    out.unshift({ startAt: iso(start), endAt: iso(end), breakMinutes: i === longest && pause ? pause : breakSum(inside), breaks: inside.length ? inside : null, durationMinutes: null });
    end = start;
    // a break right before it lies between the two bookings
    for (const x of known) if (x.end === end) end = x.start;
  }
  return out;
}
