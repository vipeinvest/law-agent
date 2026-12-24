import { contractOn, contractsBetween } from './contract';
import { diffDays } from './time';
import type { Employment, OrgRules } from './types';

const round = (n: number) => Math.round(n * 100) / 100;

/** From this day of a year on, the waiting time of six months is not over by New Year. */
const lateHire = (year: number) => `${year}-07-02`;

/** Day whose contract says how much vacation a year brings: 1 January or, in the first year, the day somebody was hired. */
const contractDay = (emp: Employment, year: number) => (emp.startDate && emp.startDate > `${year}-01-01` ? emp.startDate : `${year}-01-01`);

/** Vacation days that a calendar year brings. In the first year by the rule of the company, rounded up to whole days. */
export function entitlementOf(emp: Employment, year: number, rules: Pick<OrgRules, 'firstYearVacation'>): number {
  const [first, last] = [`${year}-01-01`, `${year}-12-31`];
  if ((emp.startDate ?? '') > last || (emp.endDate ?? last) < first) return 0;
  const days = contractOn(emp, contractDay(emp, year)).vacationDaysPerYear;
  if (rules.firstYearVacation !== 'months' || !emp.startDate || emp.startDate < lateHire(year)) return days;
  return Math.ceil(round((days * (13 - Number(emp.startDate.slice(5, 7)))) / 12));
}

export interface VacationAtEnd {
  /** To be paid out, never below zero. */
  days: number;
  /** Taken beyond the share of the last year. */
  over: number;
  /** Left of the years before; null when nobody has entered it. */
  carryOver: number | null;
  /** The account starts in this year: its days replace carry-over and entitlement. */
  start: { date: string; days: number } | null;
  /** The whole entitlement of the year … */
  entitlement: number;
  /** … and what of it falls on the time after the last day of work. */
  after: number;
  corrections: number;
  /** Approved days of the year. */
  used: number;
  /** What the year's entitlement was taken from, when somebody should look at it again. */
  check: 'contract' | 'start' | null;
}

/**
 * Open vacation on the last day of work (§ 10 UrlG): what is left of earlier years in full, the last year by calendar
 * days, less the days taken. The account itself holds the whole entitlement of the year.
 */
export function vacationAtEnd(emp: Employment, v: { year: number; available: number; entitlement: number; carryOver: number | null; start: { date: string; days: number } | null; corrections: number; taken: number; ahead: number }): VacationAtEnd {
  const from = contractDay(emp, v.year);
  const inYear = diffDays(`${v.year}-01-01`, `${v.year}-12-31`) + 1;
  const share = (contractOn(emp, from).vacationDaysPerYear * (diffDays(from, emp.endDate!) + 1)) / inYear;
  const after = Math.max(0, round(v.entitlement - share)); // the first year is rounded to whole days
  const other = contractsBetween(emp, from, emp.endDate!).some(({ contract: c }, _, [{ contract: first }]) => c.vacationDaysPerYear !== first.vacationDaysPerYear || c.workDays.length !== first.workDays.length);
  const check = other ? 'contract' : v.start && v.start.date.slice(0, 4) === emp.startDate?.slice(0, 4) ? 'start' : null;
  const used = round(v.taken + v.ahead);
  const rest = round(v.available - after - used);
  return { days: Math.max(0, rest), over: Math.max(0, -rest), carryOver: v.carryOver, start: v.start, entitlement: v.entitlement, after, corrections: v.corrections, used, check };
}
