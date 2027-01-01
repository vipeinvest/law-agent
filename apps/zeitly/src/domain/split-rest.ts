import { addDays } from './time';
import type { ISODate } from './types';

/** The least rest after a split shift, and how long its break has to be (AZG § 12 Abs 2a). */
export const SPLIT_REST_MINUTES = 480;
export const SPLIT_BREAK_MINUTES = 180;
const DAYS_TO_MAKE_UP = 28;

export interface Rest {
  /** Day of the shift after it. */
  date: ISODate;
  minutes: number;
  /** After a split shift, and long enough for one. */
  short: boolean;
}
export interface OpenRest {
  date: ISODate;
  /** What is missing to the daily rest and not made up for yet. */
  minutes: number;
  until: ISODate;
}

/** What of the shortened rests is still open: a later rest that is longer than it has to be makes up for the oldest first. */
export function openRests(rests: Rest[], daily: number, weekly: number): OpenRest[] {
  const open: OpenRest[] = [];
  for (const r of rests) {
    if (r.short) {
      open.push({ date: r.date, minutes: daily - r.minutes, until: addDays(r.date, DAYS_TO_MAKE_UP) });
      continue;
    }
    // the weekly rest comes on top of the daily one and makes up for nothing
    let more = r.minutes - daily - (r.minutes >= weekly ? weekly : 0);
    for (const o of open) {
      if (more <= 0) break;
      const taken = r.date <= addDays(o.until, 1) ? Math.min(more, o.minutes) : 0;
      o.minutes -= taken;
      more -= taken;
    }
  }
  return open.filter((o) => o.minutes > 0);
}
