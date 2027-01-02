/** Farms and vineyards have a law of their own (Landarbeitsgesetz 2021): shorter limits than elsewhere, except in the peaks that the collective agreement names. */
import { addDays, weekStart } from './time';
import type { ISODate, OrgRules, Violation } from './types';

const DAY = 660;
const WEEK = 3120;

type Farm = Pick<OrgRules, 'farm'>;
/** Days of a peak are MM-DD, both included; one may go over New Year. */
export const inPeak = ({ farm }: Farm, date: ISODate): boolean => ((day) => !!farm?.peaks.some((p) => (p.from <= p.to ? p.from <= day && day <= p.to : day >= p.from || day <= p.to)))(date.slice(5));

/** The rules with the limits of that day and of its week. A week with a day of a peak counts as one. */
export function rulesOn<T extends Farm & Pick<OrgRules, 'maxDailyMinutes' | 'maxWeeklyMinutes'>>(rules: T, date: ISODate): T {
  if (!rules.farm) return rules;
  const week = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(weekStart(date), i));
  return {
    ...rules,
    maxDailyMinutes: inPeak(rules, date) ? rules.maxDailyMinutes : Math.min(rules.maxDailyMinutes, DAY),
    maxWeeklyMinutes: week.some((d) => inPeak(rules, d)) ? rules.maxWeeklyMinutes : Math.min(rules.maxWeeklyMinutes, WEEK),
  };
}

const SECTION: Partial<Record<Violation['code'], string>> = { DAILY_MAX_EXCEEDED: ' § 160', WEEKLY_MAX_EXCEEDED: ' § 160', AVG_17W_EXCEEDED: ' § 160', WEEKEND_REST_SHORT: ' § 163' };
/** AZG and ARG do not hold there. The section is only named where it is known. */
export const byFarmLaw = (v: Violation): Violation => (/^(?:AZG|ARG)/.test(v.legalRef) ? { ...v, legalRef: `LAG 2021${SECTION[v.code] ?? ''}`, message: v.message.replace(' nach ARG', '') } : v);

/** A heading or title of a list that speaks of a season or a harvest, after which nobody stays. */
export const isSeason = (text: string): boolean => /saison|(?<!elt)ernte|(?<!\p{L})(?:wein)?lese(?!\p{L})/iu.test(text);
/** A text of a document without the sections of AZG and ARG, where they do not hold. */
export const forFarm = ({ farm }: Farm, text: string): string => (farm ? text.replace(/ \((?:§ [^()]*A[ZR]G|A[ZR]G §[^()]*)\)/g, '').replace('vom AZG ausgenommen', 'von den Höchstgrenzen ausgenommen').replace(/, § \w+ AZG(?=\))/g, '').replace(' gemäß § 26 AZG', '') : text);

/** "1.9." */
export const peakText = (day: string): string => ((([m, d]) => `${d}.${m}.`)(day.split('-').map(Number)));
export function readPeakDay(text: string): string | null {
  const m = /^(\d{1,2})\. ?(\d{1,2})\.?$/.exec(text.trim());
  const day = m && `${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return day && isPeakDay(day) ? day : null;
}
/** A day there is, the 29th of February included. */
export const isPeakDay = (day: string): boolean => /^\d\d-\d\d$/.test(day) && new Date(`2028-${day}T00:00:00Z`).toJSON()?.slice(5, 10) === day;
