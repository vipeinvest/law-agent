/**
 * In shops, whoever works on a Saturday after 13:00 has the next Saturday off (collective agreement, "Schwarz-Weiß-Regel").
 * The four Saturdays before Christmas do not count, nor do people who work on Saturdays only.
 */
import type { ISODate, ISOInstant } from './types';
import { addDays, isoWeekday, localDateTimeToInstant } from './time';

/** One of the last four Saturdays before Christmas Eve. */
export const isAdvent = (saturday: ISODate): boolean => saturday.slice(5) < '12-24' && addDays(saturday, 28) >= `${saturday.slice(0, 4)}-12-24`;

/** The Saturdays with work that should have been free. */
export function workedFreeSaturdays(work: Array<{ date: ISODate; endAt?: ISOInstant | null }>, tz: string): ISODate[] {
  const saturdays = work.filter((e) => isoWeekday(e.date) === 6);
  const late = new Set(saturdays.filter((e) => e.endAt && e.endAt > localDateTimeToInstant(e.date, '13:00', tz)).map((e) => e.date));
  return [...new Set(saturdays.map((e) => e.date))].filter((d) => late.has(addDays(d, -7)) && !isAdvent(d) && !isAdvent(addDays(d, -7)));
}
