import { contractOn, contractsBetween, weekDaysOf } from './contract';
import { addDays, diffDays } from './time';
import type { Employment, ISODate, OrgRules } from './types';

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

/** What a full year of the contract brings for some of its days, by calendar days. */
export const shareOfYear = (emp: Employment, year: number, from: ISODate, to: ISODate): number => round((contractOn(emp, contractDay(emp, year)).vacationDaysPerYear * (diffDays(from, to) + 1)) / (diffDays(`${year}-01-01`, `${year}-12-31`) + 1));

/** The working year that a day belongs to: it begins on the day somebody was hired. Without that day, the calendar year. */
export function workingYear(emp: Pick<Employment, 'startDate'>, day: ISODate): { from: ISODate; to: ISODate } {
  const begin = emp.startDate?.slice(5) ?? '01-01';
  const year = Number(day.slice(0, 4)) - (day.slice(5) < begin ? 1 : 0);
  const at = (y: number) => addDays(`${y}-${begin}`, 0); // 29 February is 1 March in other years
  return { from: at(year), to: addDays(at(year + 1), -1) };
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

/** A job of at most a working year that began in one calendar year and ends in the next. */
export const overNewYear = (emp: Pick<Employment, 'startDate' | 'endDate'>): boolean => !!emp.startDate && !!emp.endDate && emp.startDate.slice(0, 4) < emp.endDate.slice(0, 4) && emp.endDate <= workingYear(emp, emp.startDate).to;

/** What of a year's entitlement falls on the time after the last day of work, by calendar days. Nothing for people who stay. */
export function afterEnd(emp: Employment, year: number, entitlement: number, rules: Pick<OrgRules, 'firstYearVacation'>, /** days entered as what was left during this year */ entered?: number): number {
  const { startDate: start, endDate: end } = emp;
  if (!end) return 0;
  const from = contractDay(emp, year);
  const share = (a: ISODate, b: ISODate) => (contractOn(emp, a).vacationDaysPerYear * Math.max(0, diffDays(a, b) + 1)) / (diffDays(`${b.slice(0, 4)}-01-01`, `${b.slice(0, 4)}-12-31`) + 1);
  // a job of less than a year, such as a season, earns its share of one year, however many calendar years it touches
  if (overNewYear(emp)) {
    const whole = end === workingYear(emp, start!).to ? contractOn(emp, end).vacationDaysPerYear : share(start!, end);
    // what somebody had left in the second year is their share already, unless it is more than that
    if (entered !== undefined && year === Number(end.slice(0, 4))) return Math.max(0, round(entered - whole));
    const first = Math.min(entitlementOf(emp, Number(start!.slice(0, 4)), rules), whole);
    return Math.max(0, round(entitlement - (year === Number(start!.slice(0, 4)) ? first : whole - first)));
  }
  if (end > `${year}-12-31`) return 0;
  return Math.max(0, round(entitlement - share(from, end))); // the first year is rounded to whole days
}

/**
 * The days open in a year for somebody hired in it or in the one before who has had no vacation yet, as they are to be
 * entered: what the last day of work takes off is taken off by the account. Null where that is not known.
 */
export function openAtMost(emp: Employment, year: number, rules: Pick<OrgRules, 'firstYearVacation'>): number | null {
  const first = Number(emp.startDate?.slice(0, 4) ?? NaN);
  if (!(first === year || first === year - 1) || (emp.endDate && emp.endDate < `${year}-01-01`)) return null;
  const years = first === year ? [year] : [first, year];
  const whole = overNewYear(emp) && year > first;
  return round(years.reduce((n, y) => ((days) => n + days - (whole ? afterEnd(emp, y, days, rules) : 0))(entitlementOf(emp, y, rules)), 0));
}

/**
 * Open vacation on the last day of work (§ 10 UrlG): what is left of earlier years in full, the last year by calendar
 * days, less the days taken.
 */
export function vacationAtEnd(emp: Employment, v: { year: number; available: number; entitlement: number; carryOver: number | null; start: { date: string; days: number } | null; corrections: number; after: number; taken: number; ahead: number }): VacationAtEnd {
  const from = contractDay(emp, v.year);
  const other = contractsBetween(emp, from, emp.endDate!).some(({ contract: c }, _, [{ contract: first }]) => c.vacationDaysPerYear !== first.vacationDaysPerYear || weekDaysOf(c) !== weekDaysOf(first));
  const check = other ? 'contract' : v.start && (v.start.date.slice(0, 4) === emp.startDate?.slice(0, 4) || overNewYear(emp)) ? 'start' : null;
  const used = round(v.taken + v.ahead);
  const rest = round(v.available - v.after - used);
  return { days: Math.max(0, rest), over: Math.max(0, -rest), carryOver: v.carryOver, start: v.start, entitlement: v.entitlement, after: v.after, corrections: v.corrections, used, check };
}
