/** Days of vacation as a list has them, next to the days a week on which the person works and the weeks the law gives (§ 2 UrlG). */
export interface VacationSaid {
  days: number;
  perWeek: number;
  due: 5 | 6;
}

/** How a list counts days of vacation: in working days of each person, or for everybody on a week of five days or of six (Monday to Saturday). */
export type VacationBasis = 'own' | 5 | 6;

/**
 * "25 days" for somebody who works on three days a week would be more than eight weeks: most likely all are counted on five
 * days. And where all of several people have six weeks without the years of service for them, the list may count up to Saturday.
 */
export function vacationUnclear(said: VacationSaid[]): boolean {
  const weeks = said.map((x) => x.days / x.perWeek);
  return weeks.some((n) => n > 6.01) || (weeks.length > 1 && weeks.every((n) => n >= 6) && said.some((x) => x.due === 5));
}

/** In working days of the person. */
export const onOwnDays = (days: number, perWeek: number, basis: VacationBasis = 'own'): number => (basis === 'own' ? days : Math.round(((days * perWeek) / basis) * 100) / 100 || 0);
