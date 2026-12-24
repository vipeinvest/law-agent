/** Target, holiday and absence of a single day – shared by the month calculation and the vacation account. Pure functions. */
import type { Absence, AbsenceType, Employment, ISODate, OrgRules } from './types';
import { holidayMap, yearsInRange, type Holiday } from './holidays';
import { addDays, compareISODate, eachDay, isoWeekday } from './time';

export const ABSENCE_TYPES: AbsenceType[] = ['vacation', 'sick', 'time_comp', 'special_leave', 'care_leave', 'training', 'unpaid', 'other'];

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
  /** Part of the day, 0.5 or 1; less where a holiday covers the rest. */
  portion: number;
}

/**
 * Which absence comes first when a day has more than one. Sick leave of more than three calendar days interrupts
 * vacation, shorter sick leave does not (UrlG § 5); time off in lieu is used up although the person falls ill.
 */
function rank(a: Absence): number {
  if (a.type === 'time_comp') return 0;
  if (a.type !== 'sick') return 2;
  return compareISODate(a.dateTo, addDays(a.dateFrom, 3)) >= 0 ? 1 : 3;
}

export function expandAbsences(absences: Absence[], includeRequested: boolean): Map<ISODate, AbsenceShare[]> {
  const map = new Map<ISODate, AbsenceShare[]>();
  const counting = absences.filter((a) => a.status === 'approved' || (a.status === 'requested' && includeRequested));
  for (const a of counting.sort((x, y) => rank(x) - rank(y))) {
    const portion = a.dateFrom === a.dateTo ? a.portion : 1;
    for (const d of eachDay(a.dateFrom, a.dateTo)) map.set(d, [...(map.get(d) ?? []), { type: a.type, portion }]);
  }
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

export function workdayOf(date: ISODate, emp: Employment, holiday: Holiday | undefined, absences: AbsenceShare[] | undefined, plannedMinutes: number | undefined): Workday {
  let baseMinutes = 0;
  if (emp.recordsTime !== false && isEmployed(emp, date)) {
    const contract = dailyTargetMinutes(emp, isoWeekday(date));
    // nobody plans a shift for somebody who is away, so the hours of the contract count then
    baseMinutes = emp.targetMode === 'plan' ? plannedMinutes || (absences ? contract : 0) : contract;
  }
  const holidayShare = baseMinutes > 0 ? (holiday?.factor ?? 0) : 0;
  let left = 1 - holidayShare;
  const shares: AbsenceShare[] = [];
  for (const a of absences ?? []) {
    const portion = Math.min(a.portion, left);
    if (portion <= 0) continue;
    shares.push({ type: a.type, portion });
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
export function countAbsenceDays(input: AbsenceCountInput): Record<AbsenceType, number> {
  const days = Object.fromEntries(ABSENCE_TYPES.map((t) => [t, 0])) as Record<AbsenceType, number>;
  const holidays = holidayMap(yearsInRange(input.from, input.to), input.rules.extraHolidays);
  for (const [date, list] of expandAbsences(input.absences, !!input.includeRequested)) {
    if (compareISODate(date, input.from) < 0 || compareISODate(date, input.to) > 0) continue;
    const day = workdayOf(date, input.employment, holidays.get(date), list, input.plannedMinutes?.[date]);
    if (day.baseMinutes > 0) for (const a of day.absences) days[a.type] += a.portion;
  }
  return days;
}

/** All absences of a calculated day, also of months stored before there could be more than one. */
export function absencesOf(d: { absenceType?: AbsenceType; absencePortion?: number; absences?: AbsenceShare[] }): AbsenceShare[] {
  return d.absences ?? (d.absenceType ? [{ type: d.absenceType, portion: d.absencePortion ?? 1 }] : []);
}

/** What a day changes in the time account. */
export function balanceOf(d: { workedMinutes: number; creditMinutes: number; targetMinutes: number; beforeAccount?: true }): number {
  return d.beforeAccount ? 0 : d.workedMinutes + d.creditMinutes - d.targetMinutes;
}
