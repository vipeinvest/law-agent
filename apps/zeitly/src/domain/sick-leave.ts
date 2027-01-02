import { addDays, addYears, compareISODate, diffDays, eachDay } from './time';
import type { ISODate } from './types';

export interface SickLeave {
  from: ISODate;
  to: ISODate;
  /** Calendar days from the first to the last one. */
  days: number;
  /** Reported in parts with days in between that are off anyway, so whether it went on has to be checked. */
  gap: boolean;
}

/** Sick notes that follow each other are one sick leave, also when only days without work lie between them. */
export function sickLeaves(notes: Array<{ dateFrom: ISODate; dateTo: ISODate }>, isOff: (date: ISODate) => boolean): SickLeave[] {
  const out: SickLeave[] = [];
  for (const n of [...notes].sort((a, b) => compareISODate(a.dateFrom, b.dateFrom) || compareISODate(a.dateTo, b.dateTo))) {
    const last = out[out.length - 1];
    const next = last && addDays(last.to, 1);
    // more than four days off in a row are no weekend
    const between = last && n.dateFrom > next && diffDays(next, n.dateFrom) <= 4 ? Array.from(eachDay(next, addDays(n.dateFrom, -1))) : null;
    if (last && (n.dateFrom <= next || (between && between.every(isOff)))) {
      last.gap ||= n.dateFrom > next;
      if (n.dateTo > last.to) last.to = n.dateTo;
    } else out.push({ from: n.dateFrom, to: n.dateTo, days: 0, gap: false });
  }
  return out.map((s) => ({ ...s, days: diffDays(s.from, s.to) + 1 }));
}

/** An illness counts from its 11th day, an accident of more than three days from the first. */
export const ILLNESS_WAIT = 10;
export const ACCIDENT_WAIT = 3;
/** Calendar days in a working year for which there is a subsidy at most. */
export const SUBSIDY_DAYS = 42;
/** Years from the first day of continued pay in which it can be claimed. */
export const SUBSIDY_YEARS = 3;
/** Average number of employees up to which there is a subsidy, and up to which it is higher. */
export const SUBSIDY_STAFF = 50;
export const SUBSIDY_SMALL = 10;

/** First day of the working year a day lies in; without a first day at work the calendar year. */
export function workingYearStart(startDate: ISODate | null | undefined, date: ISODate): ISODate {
  if (!startDate) return `${date.slice(0, 4)}-01-01`;
  let years = Number(date.slice(0, 4)) - Number(startDate.slice(0, 4));
  if (addYears(startDate, years) > date) years--;
  return addYears(startDate, Math.max(0, years));
}

/**
 * Per sick leave the days the subsidy is for at most when it is an illness: from the 11th day, 42 in a working year.
 * What has been claimed comes first; those left out (`claim: null`) use up nothing. A short one that was claimed was an accident.
 */
export function subsidyDays(leaves: Array<SickLeave & { claim: 'claimed' | 'open' | null }>, startDate: ISODate | null | undefined): number[] {
  const used = new Map<ISODate, number>();
  const out = leaves.map(() => 0);
  for (const claim of ['claimed', 'open', null] as const) {
    leaves.forEach((s, i) => {
      if (s.claim !== claim) return;
      const first = s.days > ILLNESS_WAIT ? addDays(s.from, ILLNESS_WAIT) : claim === 'claimed' ? s.from : null;
      if (!first) return;
      const mine = new Map<ISODate, number>();
      for (const d of eachDay(first, s.to)) {
        const year = workingYearStart(startDate, d);
        if ((used.get(year) ?? 0) + (mine.get(year) ?? 0) >= SUBSIDY_DAYS) continue;
        mine.set(year, (mine.get(year) ?? 0) + 1);
        out[i]++;
      }
      if (claim) for (const [year, n] of mine) used.set(year, (used.get(year) ?? 0) + n);
    });
  }
  return out;
}
