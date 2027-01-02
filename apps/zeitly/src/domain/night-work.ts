import { workedWithin } from './breaks';
import { addDays, eachDay, localDateTimeToInstant, minutesBetween, toISODate } from './time';
import type { ISODate, TimeEntry } from './types';

/** § 12a AZG: the night is from 22 to 5, and with three hours of work in it the night counts. */
const FROM = '22:00';
const UNTIL = '05:00';
const NIGHT_MINUTES = 180;
/** So many nights in a calendar year make a night worker, unless the collective agreement says otherwise. */
export const NIGHTS_A_YEAR = 48;
/** From that age on the health check is due every year instead of every second (§ 12b AZG). */
export const YEARLY_FROM_AGE = 50;

type Piece = { startAt: string; endAt: string; breakMinutes: number; breaks?: TimeEntry['breaks'] };

/** The nights in which somebody worked, by the day on which they begin, in order. */
export function nightsOf(pieces: Piece[], tz: string): ISODate[] {
  const minutes = new Map<ISODate, number>();
  for (const p of pieces) {
    const net = minutesBetween(p.startAt, p.endAt) - p.breakMinutes;
    for (const night of eachDay(addDays(toISODate(p.startAt, tz), -1), toISODate(p.endAt, tz))) {
      const [from, until] = [localDateTimeToInstant(night, FROM, tz), localDateTimeToInstant(addDays(night, 1), UNTIL, tz)];
      const inside = workedWithin(p, (a, b) => Math.max(0, minutesBetween(a > from ? a : from, b < until ? b : until)));
      if (inside > 0) minutes.set(night, (minutes.get(night) ?? 0) + Math.min(inside, net));
    }
  }
  return [...minutes].filter(([, n]) => n >= NIGHT_MINUTES).map(([night]) => night).sort();
}
