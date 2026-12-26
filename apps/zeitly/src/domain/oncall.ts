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
  /** In turn, a week each. */
  people: string[];
  start: string;
  end: string;
  /** Saturdays, Sundays and holidays: around the clock, the same hours, or nobody. */
  daysOff: (typeof DAYS_OFF)[number];
}

export const overnight = (d: Pick<DutyDay, 'start' | 'end'>): boolean => d.end <= d.start;

/** Who is on call when, changing every week on the weekday of the first day. */
export function rotaDays(r: Rota, isHoliday: (d: ISODate) => boolean): Array<DutyDay & { userId: string }> {
  // around the clock goes on where the night before ended
  const whole = overnight(r) ? r.end : '00:00';
  return [...eachDay(r.from, addDays(r.from, r.weeks * 7 - 1))].flatMap((date, i) => {
    const off = isoWeekday(date) > 5 || isHoliday(date);
    if (off && r.daysOff === 'none') return [];
    const userId = r.people[Math.floor(i / 7) % r.people.length];
    return [{ userId, date, ...(off && r.daysOff === 'whole' ? { start: whole, end: whole } : { start: r.start, end: r.end }) }];
  });
}

export interface DutyBlock<T extends DutyDay = DutyDay> {
  from: ISODate;
  start: string;
  /** The day it ends on. */
  to: ISODate;
  end: string;
  days: T[];
}

/** Days in a row as one stretch. `days`: of one person, at most one a day. */
export function dutyBlocks<T extends DutyDay>(days: T[]): Array<DutyBlock<T>> {
  const out: Array<DutyBlock<T>> = [];
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = out.at(-1);
    const end = { to: overnight(d) ? addDays(d.date, 1) : d.date, end: d.end };
    if (last && addDays(last.days.at(-1)!.date, 1) === d.date) {
      last.days.push(d);
      Object.assign(last, end);
    } else out.push({ from: d.date, start: d.start, ...end, days: [d] });
  }
  return out;
}

/**
 * More on-call time than § 20a AZG and § 6a ARG allow: the first month with too many days, and the first with more than
 * two weekly rests. `days`: everything known of the person, also what was before.
 */
export function dutyLimits(days: DutyDay[], byQuarter: boolean): { days?: { month: string; count: number; most: number }; rests?: { month: string; count: number } } {
  const per = (list: ISODate[]) => {
    const n = new Map<string, number>();
    for (const d of new Set(list)) n.set(d.slice(0, 7), (n.get(d.slice(0, 7)) ?? 0) + 1);
    return [...n].sort(([a], [b]) => a.localeCompare(b));
  };
  const months = per(days.map((d) => d.date));
  const back = (m: string, n: number) => addDays(`${m}-15`, -30 * n).slice(0, 7);
  const most = byQuarter ? 30 : 10;
  const counts = months.map(([month, n]) => ({ month, count: byQuarter ? n + months.filter(([m]) => m === back(month, 1) || m === back(month, 2)).reduce((s, [, x]) => s + x, 0) : n, most }));
  // a night that ends after midnight reaches into the next day
  const sundays = per(days.flatMap((d) => (overnight(d) && d.end > '00:00' ? [d.date, addDays(d.date, 1)] : [d.date])).filter((d) => isoWeekday(d) === 7));
  const rests = sundays.find(([, n]) => n > 2);
  return { days: counts.find((c) => c.count > most), rests: rests && { month: rests[0], count: rests[1] } };
}
