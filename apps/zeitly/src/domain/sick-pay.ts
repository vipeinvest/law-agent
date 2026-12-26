import { contractOn } from './contract';
import { workingYearStart } from './sick-leave';
import { addDays, addYears, eachDay, isoWeekday } from './time';
import type { Employment, ISODate } from './types';

/** Weeks of full pay in a working year by completed years of service (EFZG § 2, AngG § 8), then four more at half pay. */
const FULL_WEEKS: Array<[years: number, weeks: number]> = [[25, 12], [15, 10], [1, 8], [0, 6]];
const HALF_WEEKS = 4;

export type SickPay = 'full' | 'half' | 'none';
export interface SickSpan {
  from: ISODate;
  to: ISODate;
  /** Half a day only. */
  half?: boolean;
}
type Hired = Employment & { startDate: ISODate };

export function fullPayWeeks(startDate: ISODate, date: ISODate): number {
  const year = workingYearStart(startDate, date);
  return FULL_WEEKS.find(([years]) => addYears(startDate, years) <= year)![1];
}

/**
 * What an employer owes for each day of illness: days of a working year are added up, and each year begins anew, also
 * during a sick leave. Counted in work days, so that single days weigh as much as whole weeks. Public holidays count
 * for nothing, as they are paid anyway, except on a Sunday (ARG § 7). Not for accidents at work, which have an entitlement of their own.
 */
export function sickPayDays(emp: Hired, sick: SickSpan[], isHoliday: (date: ISODate) => boolean): Map<ISODate, SickPay> {
  const out = new Map<ISODate, SickPay>();
  const used = new Map<ISODate, number>();
  for (const s of [...sick].sort((a, b) => (a.from < b.from ? -1 : 1))) {
    for (const d of eachDay(s.from < emp.startDate ? emp.startDate : s.from, s.to)) {
      const { workDays } = contractOn(emp, d);
      if (out.has(d) || !workDays.includes(isoWeekday(d)) || (isHoliday(d) && isoWeekday(d) !== 7)) continue;
      const year = workingYearStart(emp.startDate, d);
      // in weeks, as the number of work days can change within the year
      const before = used.get(year) ?? 0;
      const full = fullPayWeeks(emp.startDate, d);
      out.set(d, before < full - 1e-6 ? 'full' : before < full + HALF_WEEKS - 1e-6 ? 'half' : 'none');
      used.set(year, before + (s.half ? 0.5 : 1) / workDays.length);
    }
  }
  return out;
}

/** From when on somebody who is ill now gets half pay and none, if it goes on; null when a new working year comes first. */
export function sickPayEnds(emp: Hired, sick: SickSpan[], current: SickSpan, today: ISODate, isHoliday: (date: ISODate) => boolean): { half: ISODate | null; none: ISODate | null } {
  const until = addDays(addYears(workingYearStart(emp.startDate, today), 1), -1);
  const days = sickPayDays(emp, [...sick, { from: current.from, to: until > current.to ? until : current.to }], isHoliday);
  const year = workingYearStart(emp.startDate, today);
  const first = (pay: SickPay) => [...days].filter(([d, p]) => p === pay && d >= year && d >= current.from && d <= until).map(([d]) => d)[0] ?? null;
  return { half: first('half'), none: first('none') };
}
