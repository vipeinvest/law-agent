import { contractOn } from './contract';
import { isoWeekday, localDateTimeToInstant, minutesBetween, monthRange, nightOverlapMinutes, roundMinutes, toLocalTime } from './time';
import type { Employment, ISODate, OrgRules, TimeEntry } from './types';
import { isTravel } from './types';

export interface FlexLimits {
  /** Last day of the flexitime period. */
  end: ISODate;
  /** Most minutes that go on to the next period; null: not limited here. */
  credit: number | null;
  debt: number | null;
}

/** What somebody on flexitime may take from the period this month belongs to into the next one; null where nothing is set. */
export function flexLimits(rules: OrgRules, emp: Employment, year: number, month: number): FlexLimits | null {
  const [credit, debt] = [rules.flexCreditMinutes ?? null, rules.flexDebtMinutes ?? null];
  const months = rules.flexPeriodMonths ?? 12;
  const { to } = monthRange(year, month);
  if ((credit === null && debt === null) || emp.azgExempt || !contractOn(emp, to).gleitzeit) return null;
  const end = monthRange(year, Math.ceil(month / months) * months).to;
  // who leaves before is paid out, nothing goes on
  return emp.endDate && emp.endDate <= end ? null : { end, credit, debt };
}

/** Less than this is not worth a word: somebody clocked in a little early. */
const SMALL = 5;

/** Minutes of the day's work before the flexitime frame begins or after it has ended; breaks with their times do not count. */
export function outsideFrame(entries: TimeEntry[], rules: OrgRules): number {
  const frame = rules.flexFrame;
  if (!frame) return 0;
  const outside = (from: string, to: string) => nightOverlapMinutes(from, to, frame.end, frame.start, rules.timeZone);
  const minutes = entries.reduce((sum, e) => {
    if (!e.startAt || !e.endAt || e.type === 'oncall' || (isTravel(e.type) && !rules.travelCountsAsWork)) return sum;
    const breaks = (e.breaks ?? []).reduce((n, b) => n + outside(b.start, b.end), 0);
    return sum + Math.max(0, outside(e.startAt, e.endAt) - breaks);
  }, 0);
  return minutes < SMALL ? 0 : roundMinutes(minutes, rules.roundingMinutes);
}

/**
 * First and last minute at work on a day whose core time was not kept, otherwise null. Only who came late or left
 * early: time between two bookings can be the lunch break. `work` are the bookings of the shifts that began on the day.
 */
export function missesCore(work: TimeEntry[], rules: OrgRules, date: ISODate): { from: string; until: string } | null {
  const core = rules.flexCore;
  const timed = work.filter((e) => e.startAt && e.endAt);
  if (!core?.days.includes(isoWeekday(date)) || !timed.length) return null;
  const first = timed.reduce((a, e) => (e.startAt! < a ? e.startAt! : a), timed[0].startAt!);
  const last = timed.reduce((a, e) => (e.endAt! > a ? e.endAt! : a), timed[0].endAt!);
  const at = (time: string) => localDateTimeToInstant(date, time, rules.timeZone);
  const late = minutesBetween(at(core.start), first) >= SMALL;
  const early = minutesBetween(last, at(core.end)) >= SMALL;
  return late || early ? { from: toLocalTime(first, rules.timeZone), until: toLocalTime(last, rules.timeZone) } : null;
}
