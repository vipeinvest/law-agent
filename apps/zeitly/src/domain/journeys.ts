import { z } from 'zod';
import { clockTime, isoDate } from './fields';
import { addDays, diffDays, eachDay, localDateTimeToInstant, minutesBetween } from './time';
import type { ISODate } from './types';

const euro = (max: number) => z.number().min(0).max(max).transform((n) => Math.round(n * 100) / 100);
export const journeyRulesSchema = z.object({
  /** People can enter journeys. */
  on: z.boolean(),
  /** EUR for a full day at home; a twelfth of it for every hour begun. */
  day: euro(500),
  /** Shorter journeys, or those of just so many hours, are worth nothing. */
  minHours: z.number().int().min(0).max(12),
  /** EUR less for every lunch or dinner that was paid for. */
  meal: euro(500),
  /** EUR for a night without a bill. With 0 nights are not asked for. */
  night: euro(500),
  /** A new day begins at midnight, or 24 hours after leaving. */
  by: z.enum(['date', 'hours']),
  /** Wage types for payroll. */
  dayCode: z.string().trim().max(20),
  nightCode: z.string().trim().max(20),
});
export type JourneyRules = z.infer<typeof journeyRulesSchema>;
/** What is free of tax at home since 1 January 2025. What people are entitled to is in the collective agreement. */
export const USUAL: JourneyRules = { on: false, day: 30, minHours: 3, meal: 15, night: 17, by: 'date', dayCode: '', nightCode: '' };

export function journeyRules(settings: Record<string, unknown> | null | undefined): JourneyRules {
  const p = journeyRulesSchema.safeParse(settings?.journeys);
  return p.success ? p.data : USUAL;
}

/** Longer ones are entered in parts, so that each month gets its share. */
export const MAX_JOURNEY_DAYS = 62;
export const journeySchema = z.object({
  fromDate: isoDate,
  fromTime: clockTime,
  toDate: isoDate,
  toTime: clockTime,
  destination: z.string().trim().min(1).max(120),
  country: z.string().trim().max(60).nullable().default(null).transform((c) => c || null),
  purpose: z.string().trim().min(1).max(200),
  nights: z.number().int().min(0).max(MAX_JOURNEY_DAYS).default(0),
  meals: z.record(isoDate, z.number().int().min(1).max(2)).default({}),
});
export type JourneyInput = z.infer<typeof journeySchema>;

export interface Journey extends JourneyInput {
  id: string;
  /** Why it is not paid. */
  refused: string | null;
  paid: boolean;
  /** Another one as soon as anything about the journey changes. */
  version: string;
  /** What was paid. */
  dayAmount: number | null;
  nightAmount: number | null;
  /** Abroad: the office found that nothing is due. */
  nothingDue: boolean;
}

type Times = Pick<JourneyInput, 'fromDate' | 'fromTime' | 'toDate' | 'toTime'>;
export const startOf = (j: Times): string => `${j.fromDate} ${j.fromTime}`;
export const endOf = (j: Times): string => `${j.toDate} ${j.toTime}`;
/** Its last day, which decides on the month: one that ends at midnight belongs to the day before. */
export const lastDay = (j: Pick<Times, 'toDate' | 'toTime'>): ISODate => (j.toTime === '00:00' ? addDays(j.toDate, -1) : j.toDate);
export const nightsOf = (j: Pick<Times, 'fromDate' | 'toDate'>): number => Math.max(0, diffDays(j.fromDate, j.toDate));
export const overlap = (a: Times, b: Times): boolean => startOf(a) < endOf(b) && startOf(b) < endOf(a);
export const minutesOf = (j: Times, tz: string): number => minutesBetween(localDateTimeToInstant(j.fromDate, j.fromTime, tz), localDateTimeToInstant(j.toDate, j.toTime, tz));

export interface JourneyDay {
  /** The day on which it begins. */
  date: ISODate;
  /** Hours begun, twelve at most: so many twelfths of the full rate. */
  twelfths: number;
  meals: number;
  amount: number;
}

/**
 * When the meals of a day were eaten, as far as anybody can tell: two are lunch and dinner, a single one is lunch
 * unless the journey only began afterwards.
 */
const mealTimes = (j: Times, date: ISODate, n: number): string[] => (n > 1 ? ['12:00', '19:00'] : n ? [date === j.fromDate && j.fromTime > '12:00' ? '19:00' : '12:00'] : []);

/** What each day of a journey is worth. Meals never take more than the day they were eaten on. */
export function journeyDays(j: Times & Pick<JourneyInput, 'meals'>, r: Pick<JourneyRules, 'day' | 'minHours' | 'meal' | 'by'>, tz: string): JourneyDay[] {
  if (endOf(j) <= startOf(j) || nightsOf(j) > MAX_JOURNEY_DAYS || minutesOf(j, tz) <= r.minHours * 60) return [];
  const [start, end] = [localDateTimeToInstant(j.fromDate, j.fromTime, tz), localDateTimeToInstant(j.toDate, j.toTime, tz)];
  const out: JourneyDay[] = [];
  for (const date of eachDay(j.fromDate, j.toDate)) {
    // 24 hours are 24 hours, also when the clock is changed in between
    const after = (n: number) => new Date(new Date(start).getTime() + n * 864e5).toISOString();
    const n = diffDays(j.fromDate, date);
    const [a, b] = r.by === 'date' ? [localDateTimeToInstant(date, '00:00', tz), localDateTimeToInstant(addDays(date, 1), '00:00', tz)] : [after(n), after(n + 1)];
    const minutes = minutesBetween(a < start ? start : a, b > end ? end : b);
    if (minutes > 0) out.push({ date, twelfths: Math.min(12, Math.ceil(minutes / 60)), meals: 0, amount: 0 });
  }
  for (const [date, n] of Object.entries(j.meals)) {
    for (const time of mealTimes(j, date, n)) {
      const day = r.by === 'hours' && time < j.fromTime ? addDays(date, -1) : date;
      // before the first part or after the last one: the nearest
      const part = [...out].reverse().find((d) => d.date <= day) ?? out[0];
      if (part) part.meals++;
    }
  }
  for (const d of out) d.amount = Math.max(0, Math.round((Math.round(r.day * 100) * d.twelfths) / 12) - d.meals * Math.round(r.meal * 100)) / 100;
  return out;
}

const cents = (n: number) => Math.round(n * 100) / 100;
export interface Worth {
  day: number;
  night: number;
}
/** EUR for a journey; null for one abroad, for which the office looks up the rates of the country. */
export function journeyWorth(j: Times & Pick<JourneyInput, 'meals' | 'nights' | 'country'>, r: JourneyRules, tz: string): Worth | null {
  if (j.country) return null;
  return { day: cents(journeyDays(j, r, tz).reduce((n, d) => n + d.amount, 0)), night: cents(j.nights * r.night) };
}
/** What was paid, or what it is worth as long as nothing was. */
export const worthOf = (j: Journey, r: JourneyRules, tz: string): Worth | null => (j.paid ? { day: j.dayAmount ?? 0, night: j.nightAmount ?? 0 } : j.nothingDue ? { day: 0, night: 0 } : journeyWorth(j, r, tz));
export const totalOf = (w: Worth | null): number => (w ? cents(w.day + w.night) : 0);

/** Days on which more than one journey is entered: together they may be worth more than a full day. */
export function sharedDays(all: Array<Times & { refused: string | null }>): Set<ISODate> {
  const seen = new Set<ISODate>();
  const out = new Set<ISODate>();
  for (const j of all) if (!j.refused) for (const d of eachDay(j.fromDate, lastDay(j))) (seen.has(d) ? out : seen).add(d);
  return out;
}
