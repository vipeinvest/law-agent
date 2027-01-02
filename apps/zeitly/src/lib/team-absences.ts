import 'server-only';
import type { DbClient } from '@/db/client';
import { contractOn } from '@/domain/contract';
import { holidayMap } from '@/domain/holidays';
import { contractAt } from '@/domain/stays';
import { eachDay, isoWeekday, monthRange } from '@/domain/time';
import type { AbsenceType } from '@/domain/types';
import { dailyTargetMinutes, expandAbsences, isEmployed } from '@/domain/workday';
import type { Session } from './auth';
import { orgRules, userEmployment, type UserRow } from './org';
import { listOrgAbsences, toAbsence, visibleUsers, visibleUsersBetween, type AbsenceRow } from './repo';

export interface CalendarCell {
  date: string;
  /** Day on which the person would not work anyway. */
  free: boolean;
  absence?: { type: AbsenceType; half: boolean; minutes?: number; requested: boolean };
}

export interface CalendarRow {
  user: UserRow;
  cells: CalendarCell[];
}

export interface AbsenceCalendar {
  days: Array<{ date: string; weekday: number; holiday?: string; away: number }>;
  rows: CalendarRow[];
  /** Everything approved or requested in the month, by first day. */
  absences: AbsenceRow[];
  /** Everybody the manager sees here, also outside the chosen department. */
  everyone: UserRow[];
}

/** Who of the people a manager sees is away in a month. */
export async function absenceCalendar(db: DbClient, s: Session, year: number, month: number, department?: string): Promise<AbsenceCalendar> {
  const { from, to } = monthRange(year, month);
  const rules = orgRules(s.org);
  const holidays = holidayMap([year], rules.extraHolidays);
  // people who do not record their time appear when they are away
  const [present, visible, entered] = await Promise.all([visibleUsersBetween(db, s.user, from, to), visibleUsers(db, s.user, { includeInactive: true }), listOrgAbsences(db, s.org.id, from, to)]);
  const away = entered.filter((a) => a.status !== 'rejected');
  const everyone = visible.filter((u) => u.role !== 'payroll' && (present.some((p) => p.id === u.id) || (u.active && away.some((a) => a.user_id === u.id))));
  // a department that nobody here belongs to is no choice
  const chosen = everyone.some((u) => u.department_id === department) ? department : undefined;
  const users = everyone.filter((u) => !chosen || u.department_id === chosen);
  const known = new Set(users.map((u) => u.id));
  const absences = away.filter((a) => known.has(a.user_id));
  const dates = Array.from(eachDay(from, to));
  const rows = users.map((user): CalendarRow => {
    const emp = userEmployment(user, rules);
    const mine = absences.filter((a) => a.user_id === user.id).map(toAbsence);
    const [approved, all] = [expandAbsences(mine, false, from, to), expandAbsences(mine, true, from, to)];
    return {
      user,
      cells: dates.map((date) => {
        const then = contractAt(emp, date);
        const contract = contractOn(then, date);
        const roster = contract.targetMode === 'plan';
        const free = (holidays.get(date)?.factor ?? 0) >= 1 || !isEmployed(then, date) || (!roster && dailyTargetMinutes(contract, isoWeekday(date)) === 0);
        const a = approved.get(date)?.[0] ?? all.get(date)?.[0];
        return { date, free, ...(a ? { absence: { type: a.type, half: a.portion < 1, ...(a.minutes ? { minutes: a.minutes } : {}), requested: !approved.has(date) } } : {}) };
      }),
    };
  });
  return {
    days: dates.map((date, i) => ({ date, weekday: isoWeekday(date), holiday: holidays.get(date)?.name, away: rows.filter((r) => r.cells[i].absence && !r.cells[i].free).length })),
    rows,
    absences,
    everyone,
  };
}
