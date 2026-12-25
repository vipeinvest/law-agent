import type { ISODate } from './types';
import { addDays, isoWeekday } from './time';

/** When somebody cannot work or would like to: a wish for the planner, no absence. */
export interface Availability {
  id: string;
  kind: 'no' | 'yes';
  /** Every week on this day (1 = Monday), within `from` and `to` if given; null = the days `from`..`to`. */
  weekday: number | null;
  from: ISODate | null;
  to: ISODate | null;
  /** HH:MM; null = from the start or until the end of the day. */
  start: string | null;
  end: string | null;
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const DAY = 1440;

export const appliesOn = (a: Availability, date: ISODate): boolean => (a.from ?? '') <= date && (a.to ?? '9999') >= date && (a.weekday === null || a.weekday === isoWeekday(date));

/** What counts on a day: what somebody entered for this very day goes before what is so every week. */
export function availabilityOn(list: Availability[], date: ISODate): Availability[] {
  const day = list.filter((a) => appliesOn(a, date));
  const special = day.filter((a) => a.weekday === null);
  const covers = (a: Availability) => special.some((x) => (x.start ?? '') <= (a.start ?? '') && (x.end ?? '24:00') >= (a.end ?? '24:00'));
  return [...special, ...day.filter((a) => a.weekday !== null && !covers(a))];
}

/** The entries that concern a shift; `end` before `start` means the next day. */
export function availabilityFor(list: Availability[], shift: { date: ISODate; start: string; end: string }): { no: Availability[]; yes: Availability[] } {
  const from = minutes(shift.start);
  const to = minutes(shift.end) > from ? minutes(shift.end) : minutes(shift.end) + DAY;
  const span = (a: Availability, offset: number) => [offset + (a.start ? minutes(a.start) : 0), offset + (a.end ? minutes(a.end) : DAY)];
  const near = [0, 1].flatMap((n) => availabilityOn(list, addDays(shift.date, n)).map((a) => ({ a, at: span(a, n * DAY) })));
  const hit = near.filter(({ at }) => at[0] < to && at[1] > from);
  return {
    no: Array.from(new Set(hit.filter(({ a }) => a.kind === 'no').map(({ a }) => a))),
    // a wish has to cover the whole shift on the day it begins
    yes: near.filter(({ a, at }) => a.kind === 'yes' && at[0] <= from && (at[1] >= to || (at[1] === DAY && to > DAY))).map(({ a }) => a),
  };
}
