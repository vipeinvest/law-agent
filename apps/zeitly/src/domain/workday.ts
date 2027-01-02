/** Target, holiday and absence of a single day – shared by the month calculation and the vacation account. Pure functions. */
import type { Absence, AbsenceType, Employment, ISODate, OrgRules, PeriodSummary } from './types';
import { bookedMinutes } from './settlement';
import { contractNo, contractOn, sameWork } from './contract';
import { holidayMap, yearsInRange, type Holiday } from './holidays';
import { addDays, compareISODate, eachDay, isoWeekday, weekStart } from './time';

export const ABSENCE_TYPES: AbsenceType[] = ['vacation', 'sick', 'time_comp', 'special_leave', 'care_leave', 'training', 'unpaid', 'bad_weather', 'other'];

/** With a free contract these are the hours that were agreed: nobody owes them, but a day of vacation is measured by them. */
export function dailyTargetMinutes(emp: Employment, weekday: number): number {
  if (!emp.workDays.includes(weekday)) return 0;
  const pattern = emp.dailyPattern?.[weekday];
  if (pattern != null) return pattern;
  return Math.round(emp.weeklyMinutes / Math.max(1, emp.workDays.length));
}

export function isEmployed(emp: Employment, date: ISODate): boolean {
  if (emp.startDate && compareISODate(date, emp.startDate) < 0) return false;
  if (emp.endDate && compareISODate(date, emp.endDate) > 0) return false;
  return true;
}

export interface AbsenceShare {
  type: AbsenceType;
  /** Part of the day, 0.5 or 1; less where a holiday covers the rest, and what the hours come to. */
  portion: number;
  /** The hours that were taken, when they were entered as such. */
  minutes?: number;
}

/**
 * Which absence comes first when a day has more than one. Sick leave of more than three calendar days interrupts
 * vacation, shorter sick leave does not (UrlG § 5); every other leave gives way to any sick leave. Time off in lieu is
 * used up although the person falls ill.
 */
function rank(a: Absence, longSick: Set<Absence>): number {
  if (a.type === 'time_comp') return 0;
  if (a.type === 'sick') return longSick.has(a) ? 1 : 3;
  return a.type === 'vacation' ? 2 : 4;
}

/** Sick notes of an illness of more than three days, also when it was reported in several parts without a gap. */
function longSickLeave(absences: Absence[]): Set<Absence> {
  const long = new Set<Absence>();
  let part: Absence[] = [];
  let end = '';
  const close = () => {
    if (part.length && compareISODate(end, addDays(part[0].dateFrom, 3)) >= 0) part.forEach((a) => long.add(a));
  };
  for (const a of absences.filter((x) => x.type === 'sick').sort((x, y) => compareISODate(x.dateFrom, y.dateFrom))) {
    if (part.length && compareISODate(a.dateFrom, addDays(end, 1)) > 0) {
      close();
      part = [];
      end = '';
    }
    part.push(a);
    if (a.dateTo > end) end = a.dateTo;
  }
  close();
  return long;
}

/** Days that are taken off, between `from` and `to` only: an absence may go on for years. */
export function expandAbsences(absences: Absence[], includeRequested: boolean, from: ISODate, to: ISODate): Map<ISODate, AbsenceShare[]> {
  const map = new Map<ISODate, AbsenceShare[]>();
  const counting = absences.filter((a) => a.status === 'approved' || (a.status === 'requested' && includeRequested));
  const longSick = longSickLeave(counting);
  for (const a of counting.sort((x, y) => rank(x, longSick) - rank(y, longSick))) {
    const one = a.dateFrom === a.dateTo;
    const share = { type: a.type, portion: one ? a.portion : 1, ...(one && a.minutes ? { minutes: a.minutes } : {}) };
    for (const d of eachDay(a.dateFrom > from ? a.dateFrom : from, a.dateTo < to ? a.dateTo : to)) map.set(d, [...(map.get(d) ?? []), share]);
  }
  // vacation is taken in whole or half days, so hours off beside it get what it leaves
  for (const [d, shares] of map) if (shares.some((x) => x.minutes) && shares.some((x) => x.type === 'vacation')) map.set(d, [...shares.filter((x) => !x.minutes), ...shares.filter((x) => x.minutes)]);
  return map;
}

export interface Workday {
  /** Hours of the day before anything is taken off; 0 = no work day. */
  baseMinutes: number;
  /** Part of the day that a holiday covers. */
  holidayShare: number;
  /** Absences on the rest of the day; together never more than the day. */
  absences: AbsenceShare[];
}

/**
 * Hours of a day by contract or roster. With a roster, nobody plans a shift for somebody who is away or on a public
 * holiday: then the days of the contract count, but only as many as the roster leaves open in that week. Days off come
 * first. A holiday gets what hours are left after them, and nothing when the shifts already have all of the contract.
 * Some hours off do not make a day without a shift a day of work.
 */
function baseMinutesOf(date: ISODate, person: Employment, absences: Map<ISODate, AbsenceShare[]>, planned: Record<ISODate, number> | undefined, holidays: Map<ISODate, Holiday>): number {
  const emp = contractOn(person, date);
  if (emp.recordsTime === false || !isEmployed(emp, date)) return 0;
  const contract = dailyTargetMinutes(emp, isoWeekday(date));
  if (emp.targetMode !== 'plan') return contract;
  if (planned?.[date]) return planned[date];
  const free = (d: ISODate) => !planned?.[d] && isEmployed(emp, d) && dailyTargetMinutes(contractOn(person, d), isoWeekday(d)) > 0;
  const isOff = (d: ISODate) => !!absences.get(d)?.some((a) => !a.minutes);
  const away = (d: ISODate) => free(d) && isOff(d);
  const holiday = (d: ISODate) => free(d) && !isOff(d) && holidays.get(d)?.factor === 1;
  if (!away(date) && !holiday(date)) return 0;
  const monday = weekStart(date);
  // a new contract starts with its own days: shifts and days off under another one before do not use them up. The other
  // way round nothing is left out, so a change never alters the days before it.
  const counts = (d: ISODate) => contractNo(person, d) >= contractNo(person, date) || sameWork(contractOn(person, d), emp);
  const all = Array.from(eachDay(monday, addDays(monday, 6)));
  const week = all.filter(counts);
  const before = all.filter((d) => !counts(d) && emp.workDays.includes(isoWeekday(d)));
  const open = emp.workDays.length - before.length - week.filter((d) => planned?.[d]).length;
  if (away(date)) return week.filter((d) => d < date && away(d)).length < open ? contract : 0;
  const first = [...week.filter(away), ...week.filter((d) => d < date && holiday(d))];
  if (first.length >= open) return 0;
  const sum = (days: ISODate[], of: (d: ISODate) => number) => days.reduce((n, d) => n + of(d), 0);
  const hours = (d: ISODate) => dailyTargetMinutes(emp, isoWeekday(d));
  return Math.min(contract, Math.max(0, emp.weeklyMinutes - sum(before, hours) - sum(week, (d) => planned?.[d] ?? 0) - sum(first, hours)));
}

/** `holidays`, `absences` and `planned` have to cover the whole calendar week of the day. */
export function workdayOf(date: ISODate, emp: Employment, holidays: Map<ISODate, Holiday>, absencesByDay: Map<ISODate, AbsenceShare[]>, planned: Record<ISODate, number> | undefined): Workday {
  const baseMinutes = baseMinutesOf(date, emp, absencesByDay, planned, holidays);
  const holidayShare = baseMinutes > 0 ? (holidays.get(date)?.factor ?? 0) : 0;
  let left = 1 - holidayShare;
  const shares: AbsenceShare[] = [];
  for (const a of absencesByDay.get(date) ?? []) {
    const portion = Math.min(a.minutes && baseMinutes > 0 ? a.minutes / baseMinutes : a.portion, left);
    if (portion <= 0) continue;
    shares.push({ type: a.type, portion, ...(a.minutes && baseMinutes > 0 ? { minutes: Math.round(portion * baseMinutes) } : {}) });
    left -= portion;
  }
  return { baseMinutes, holidayShare, absences: shares };
}

export interface AbsenceCountInput {
  rules: OrgRules;
  employment: Employment;
  absences: Absence[];
  from: ISODate;
  to: ISODate;
  includeRequested?: boolean;
  /** Published shifts, needed for employment.targetMode 'plan'. */
  plannedMinutes?: Record<ISODate, number>;
}

/** Absence days by type, counted exactly as in the month calculation. */
export const countAbsenceDays = (input: AbsenceCountInput): Record<AbsenceType, number> => countAbsences(input, (portion) => portion);
/** The same in minutes of the target: what time off takes from the time account. */
export const absenceMinutes = (input: AbsenceCountInput): Record<AbsenceType, number> => countAbsences(input, (portion, base) => Math.round(base * portion));

function countAbsences(input: AbsenceCountInput, size: (portion: number, baseMinutes: number) => number): Record<AbsenceType, number> {
  const out = Object.fromEntries(ABSENCE_TYPES.map((t) => [t, 0])) as Record<AbsenceType, number>;
  const holidays = holidayMap(yearsInRange(addDays(input.from, -7), addDays(input.to, 7)), input.rules.extraHolidays);
  const employment = { ...input.employment, recordsTime: true }; // days off are days off, with or without a time account
  // whole weeks: with a roster, the open days of a week depend on its other days
  const byDay = expandAbsences(input.absences, !!input.includeRequested, addDays(input.from, -7), addDays(input.to, 7));
  for (const date of byDay.keys()) {
    if (compareISODate(date, input.from) < 0 || compareISODate(date, input.to) > 0) continue;
    const day = workdayOf(date, employment, holidays, byDay, input.plannedMinutes);
    if (day.baseMinutes <= 0) continue;
    // two half days of the same kind are one day, also when half of it is not a whole minute
    for (const type of new Set(day.absences.map((a) => a.type))) out[type] += size(day.absences.reduce((n, a) => n + (a.type === type ? a.portion : 0), 0), day.baseMinutes);
  }
  return out;
}

/** All absences of a calculated day, also of months stored before there could be more than one. */
export function absencesOf(d: { absenceType?: AbsenceType; absencePortion?: number; absences?: AbsenceShare[] }): AbsenceShare[] {
  return d.absences ?? (d.absenceType ? [{ type: d.absenceType, portion: d.absencePortion ?? 1 }] : []);
}

/** What a day changes in the time account. */
export function balanceOf(d: { workedMinutes: number; creditMinutes: number; targetMinutes: number; holidayPaidMinutes?: number; beforeAccount?: true }): number {
  return d.beforeAccount ? 0 : d.workedMinutes + d.creditMinutes - d.targetMinutes - (d.holidayPaidMinutes ?? 0);
}

/** The account as of yesterday evening: overtime of the running month is settled with its end, not day by day. */
export const balanceToDate = (s: PeriodSummary, today: ISODate): number => s.balanceStartMinutes + bookedMinutes(s) + (s.rosterOverToDate ?? s.rosterOverMinutes ?? 0) + s.days.reduce((sum, d) => sum + (d.date < today ? balanceOf(d) : 0), 0);
