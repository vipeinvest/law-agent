/**
 * Whether an all-in salary covers the overtime of a year (OGH: checked over the calendar year unless something else was
 * agreed). What is paid beyond the base salary is held against the overtime with its surcharges, at the hourly rate of
 * the collective agreement. Only the twelve monthly salaries count: the dividers usually hold the special payments.
 */
export interface PayTerms {
  /** First month, "2026-01". */
  from: string;
  /** Euros a month before tax: all of it, and the part for the normal hours. */
  pay: number;
  base: number;
  /** Of the collective agreement, so for full time: base / divider = an hour of overtime without its surcharge. */
  divider: number;
  /** Hours of the contract it was agreed for as part of the normal week, up to 1. The base salary of 20 hours pays 20 hours, so an hour of it is no cheaper. */
  part?: number;
}
export interface Hours {
  ot50: number;
  ot100: number;
  extra: number;
  /** Extra hours that the collective agreement leaves without a surcharge. */
  plain: number;
}
export interface AllInMonth {
  month: string;
  /** Part of the month that is paid under an all-in contract, 0 to 1. */
  share: number;
  /** How much of it is over, 0 to 1. */
  past: number;
  /** Hours the salary has to cover, in minutes. A week counts in the month it ends in, so there may be some in a month without a salary. */
  hours: Hours;
  /** The hours of the contract are others than when the salary was entered, so it says nothing about this month. */
  outdated?: boolean;
}
export interface AllInCheck {
  hours: Hours;
  /** Months without a salary on record; then there are no amounts. */
  missing: string[];
  /** Salary of the last month that has begun. */
  last: PayTerms | null;
  /** Euros: the overtime so far, and what the salary holds for it in the whole year. */
  worth: number;
  room: number;
  /** All months are over. */
  over: boolean;
  /** Overtime at 50 % that still fits in, in minutes; 0 when nothing is left. */
  free: number;
  /** Euros that will be missing at the end of the year when it goes on like this; 0 when it will do. */
  outlook: number;
}

export const EXTRA_PERCENT = 25;
const KINDS = ['ot50', 'ot100', 'extra', 'plain'] as const;
const cents = (n: number) => Math.round(n * 100) / 100;
export const termsIn = (terms: PayTerms[], month: string): PayTerms | null => terms.reduce<PayTerms | null>((best, t) => (t.from <= month && (!best || t.from > best.from) ? t : best), null);
export const hourOf = (t: PayTerms): number => t.base / (t.divider * (t.part ?? 1));
/** The hours of a contract as part of the normal week. */
export const partOf = (weekly: number, fullTime: number): number => (weekly > 0 && weekly < fullTime ? weekly / fullTime : 1);

export function checkAllIn(months: AllInMonth[], terms: PayTerms[]): AllInCheck {
  const own = months.filter((m) => m.share > 0 || KINDS.some((k) => m.hours[k] > 0));
  const hours = { ot50: 0, ot100: 0, extra: 0, plain: 0 };
  const missing: string[] = [];
  let [worth, room, past, all] = [0, 0, 0, 0];
  for (const m of own) {
    for (const k of KINDS) hours[k] += m.hours[k];
    all += m.share;
    past += m.share * m.past;
    const t = termsIn(terms, m.month);
    if (!t || m.outdated) {
      missing.push(m.month);
      continue;
    }
    room += (t.pay - t.base) * m.share;
    worth += (hourOf(t) * (m.hours.ot50 * 1.5 + m.hours.ot100 * 2 + m.hours.extra * (1 + EXTRA_PERCENT / 100) + m.hours.plain)) / 60;
  }
  const over = own.every((m) => !m.share || m.past >= 1);
  const end = own.findLast((m) => !m.share || m.past > 0) ?? own[own.length - 1];
  const last = end ? termsIn(terms, end.month) : null;
  const left = cents(room) - cents(worth);
  return {
    hours,
    missing,
    last,
    worth: cents(worth),
    room: cents(room),
    over,
    free: last && left > 0 ? Math.floor((left / (hourOf(last) * 1.5)) * 60 + 1e-6) : 0,
    // a few days say nothing about a year
    outlook: over || past < 1 ? 0 : Math.max(0, cents((worth / past) * all - room)),
  };
}

export interface YearCover {
  worth: number;
  room: number;
  /** For each month, how much of its overtime the salary still holds, 0 to 1; null without overtime. */
  held: Array<number | null>;
}
/** The same sum for a year of full-time work whose overtime is entered by hand, in hours. What comes first is covered first; `double` (100 %) is spread over the year. */
export function coverYear(t: PayTerms, hours: number[], double: number): YearCover {
  const room = cents((t.pay - t.base) * 12);
  let used = 0;
  const held = hours.map((h) => {
    const cost = hourOf(t) * (h * 1.5 + (double / 12) * 2);
    const left = Math.max(0, room - used);
    used += cost;
    return cost > 0 ? Math.min(1, left / cost) : null;
  });
  return { worth: cents(used), room, held };
}
