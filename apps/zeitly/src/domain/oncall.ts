import type { ISODate } from './types';
import { addDays, eachDay, isoWeekday } from './time';

/** One day on call; an end that is not after the start is on the next day, the same time is 24 hours. */
export interface DutyDay {
  date: ISODate;
  start: string;
  end: string;
}
export const DAYS_OFF = ['whole', 'same', 'none'] as const;
export interface Rota {
  from: ISODate;
  weeks: number;
  /** In turn, a week each, or with `every` a day each. */
  people: string[];
  /** On call only every so many days, as pharmacies of a town take turns, and the next person each time; 1 is every day. */
  every?: number;
  start: string;
  end: string;
  /** Where Friday is short: when it begins on that day. */
  friday?: string;
  /** Saturdays, Sundays and holidays: around the clock, the same hours, or nobody. */
  daysOff: (typeof DAYS_OFF)[number];
}

export const overnight = (d: Pick<DutyDay, 'start' | 'end'>): boolean => d.end <= d.start;

/** Who is on call when, changing every week on the weekday of the first day, or with every duty. */
export function rotaDays(r: Rota, isHoliday: (d: ISODate) => boolean): Array<DutyDay & { userId: string }> {
  // around the clock goes on where the night before ended
  const whole = overnight(r) ? r.end : '00:00';
  let turn = 0;
  return [...eachDay(r.from, addDays(r.from, r.weeks * 7 - 1))].flatMap((date, i) => {
    if (r.every && i % r.every) return [];
    const off = isoWeekday(date) > 5 || isHoliday(date);
    if (off && r.daysOff === 'none') return [];
    const userId = r.people[(r.every ? turn++ : Math.floor(i / 7)) % r.people.length];
    return [{ userId, date, ...(off && r.daysOff === 'whole' ? { start: whole, end: whole } : { start: (isoWeekday(date) === 5 && !off && r.friday) || r.start, end: r.end }) }];
  });
}

/** Days in a row of one person, whatever their hours. */
export interface DutyBlock<T extends DutyDay = DutyDay> {
  from: ISODate;
  /** The last day, which may end on the one after it. */
  to: ISODate;
  days: T[];
}

/** `days`: of one person, at most one a day. */
export function dutyBlocks<T extends DutyDay>(days: T[]): Array<DutyBlock<T>> {
  const out: Array<DutyBlock<T>> = [];
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = out.at(-1);
    if (last && addDays(last.to, 1) === d.date) {
      last.days.push(d);
      last.to = d.date;
    } else out.push({ from: d.date, to: d.date, days: [d] });
  }
  return out;
}

/**
 * Months with more on-call time than § 20a AZG and § 6a ARG allow: too many days, or more than two weekly rests. Only
 * months that the planned days count in. `days`: everything known of the person, also what is before and after.
 */
export function dutyLimits(days: DutyDay[], byQuarter: boolean, planned: DutyDay[] = days): { most: number; days: Array<{ month: string; count: number }>; rests: Array<{ month: string; count: number }> } {
  const per = (list: ISODate[]) => {
    const n = new Map<string, number>();
    for (const d of new Set(list)) n.set(d.slice(0, 7), (n.get(d.slice(0, 7)) ?? 0) + 1);
    return [...n].sort(([a], [b]) => a.localeCompare(b));
  };
  const back = (m: string, n: number) => addDays(`${m}-15`, -30 * n).slice(0, 7);
  // a night that ends after midnight reaches into the next day
  const sundays = (list: DutyDay[]) => list.flatMap((d) => (overnight(d) && d.end > '00:00' ? [d.date, addDays(d.date, 1)] : [d.date])).filter((d) => isoWeekday(d) === 7);
  const months = per(days.map((d) => d.date));
  const [ownMonths, ownSundays] = [new Set(planned.map((d) => d.date.slice(0, 7))), new Set(sundays(planned).map((d) => d.slice(0, 7)))];
  const window = (m: string) => (byQuarter ? [m, back(m, 1), back(m, 2)] : [m]);
  const most = byQuarter ? 30 : 10;
  return {
    most,
    days: months.map(([month]) => ({ month, count: months.filter(([m]) => window(month).includes(m)).reduce((n, [, x]) => n + x, 0) })).filter((c) => c.count > most && window(c.month).some((m) => ownMonths.has(m))),
    rests: per(sundays(days)).filter(([m, n]) => n > 2 && ownSundays.has(m)).map(([month, count]) => ({ month, count })),
  };
}
