import type { ISODate } from './types';

/** A week of part-time work, whole, whatever month its days belong to. */
export interface ExtraWeek {
  /** Hours above the contract up to full time. */
  extra: number;
  overtime: number;
  /** What each day adds to or takes from the hours of the contract, also before the time account starts. */
  days: Array<{ date: ISODate; balance: number; timeOff: number }>;
}
export interface QuarterHours {
  /** Extra hours of part-time work so far. */
  extra: number;
  /** Of these, not made up for by shorter days yet. */
  open: number;
  /** Time off in lieu already approved for the rest of the quarter, as far as it makes up for them. */
  planned: number;
}

/**
 * Extra hours of part-time work carry a surcharge of 25 % unless they are made up for 1:1 within the quarter they
 * fall in (§ 19d Abs 3a, 3b AZG). `weeks` are those that end in the quarter, as in payroll; days from `today` on only
 * count when time off is approved for them. An indication: collective agreements may set other periods, and time off
 * taken for hours of the quarter before counts for this one. `paid`: extra hours of the quarter that are paid out.
 */
export function quarterHours(weeks: ExtraWeek[], today: ISODate, paid = 0): QuarterHours {
  const sum = (f: (w: ExtraWeek) => number) => weeks.reduce((n, w) => n + f(w), 0);
  const extra = sum((w) => w.extra);
  const account = sum((w) => w.days.reduce((n, d) => n + (d.date < today ? d.balance : 0), 0));
  const open = Math.max(0, Math.min(extra, account - sum((w) => w.overtime)) - paid);
  const planned = sum((w) => w.days.reduce((n, d) => n + (d.date >= today ? d.timeOff : 0), 0));
  return { extra, open, planned: Math.min(open, planned) };
}
