import { isoWeekKey } from './time';
import type { DayResult, ISODate, WeekResult } from './types';

/** Working time that no holiday or absence covers; halves of an odd target can be a minute off. */
export const needsTime = (d: Pick<DayResult, 'targetMinutes' | 'creditMinutes' | 'timeCompMinutes'>) => d.targetMinutes - d.creditMinutes - d.timeCompMinutes > 1;

/** Days that are over, had working time to be done, and have neither a booking nor an absence for all of it. */
export function missingDays(days: DayResult[], today: ISODate, requested: Array<{ from: ISODate; to: ISODate }> = []): ISODate[] {
  return days
    .filter((d) => d.date < today && !d.entries.length && needsTime(d))
    .map((d) => d.date)
    .filter((date) => !requested.some((r) => r.from <= date && r.to >= date)); // waits for the manager, not for the person
}

/** Days of weeks without a single shift, for people whose target comes from the roster: their work counts as plus from the first minute. */
export function unplannedDays(days: DayResult[], byRoster: (date: ISODate) => boolean, weeks: Array<Pick<WeekResult, 'isoWeek' | 'roster'>>): DayResult[] {
  const planned = new Set(weeks.filter((w) => w.roster).map((w) => w.isoWeek));
  // months approved before the weeks said so: hours to work that are no absence and no holiday came from a shift
  for (const d of days) if (d.targetMinutes > 0 && !d.absenceType && !d.isHoliday && byRoster(d.date)) planned.add(isoWeekKey(d.date));
  return days.filter((d) => !planned.has(isoWeekKey(d.date)) && !d.beforeAccount && byRoster(d.date));
}

/** Missing days with less than their whole working time to fill: half a holiday or half a day off. */
export const partlyCovered = (days: DayResult[], missing: ISODate[]): ISODate[] => days.filter((d) => missing.includes(d.date) && d.creditMinutes + d.timeCompMinutes > 0).map((d) => d.date);

/** Missing days that follow each other, days off in between included: probably one absence. */
export function missingRuns(days: DayResult[], missing: ISODate[]): ISODate[][] {
  const runs: ISODate[][] = [];
  let open = false;
  for (const d of days) {
    if (missing.includes(d.date)) {
      if (open) runs[runs.length - 1].push(d.date);
      else runs.push([d.date]);
      open = true;
    } else if (d.entries.length || d.absenceType || needsTime(d)) open = false;
  }
  return runs;
}
