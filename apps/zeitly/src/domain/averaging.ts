import { contractOn } from './contract';
import { monthRange } from './time';
import type { Employment, ISODate, OrgRules } from './types';

type Terms = Pick<Employment, 'gleitzeit' | 'readinessWeekMinutes' | 'averagingWeekMinutes'>;

/** Longest normal week of a contract whose hours are averaged over a longer time; 0 without, and beside flexitime or readiness, which have limits of their own. */
export const averagingWeek = (c: Terms): number => (c.gleitzeit || c.readinessWeekMinutes ? 0 : (c.averagingWeekMinutes ?? 0));

/** Last day of the time that the hours of this month are averaged over; null where that is not set, or for whoever leaves before. */
export function averagingEnd(rules: OrgRules, emp: Employment, year: number, month: number): ISODate | null {
  const last = rules.averagingEndMonth;
  if (!last || emp.azgExempt || emp.recordsTime === false || !averagingWeek(contractOn(emp, monthRange(year, month).to))) return null;
  const end = monthRange(month <= last ? year : year + 1, last).to;
  return emp.endDate && emp.endDate <= end ? null : end;
}
