import 'server-only';
import type { DbClient } from '@/db/client';
import { addDays, monthRange } from '@/domain/time';
import type { AbsenceType } from '@/domain/types';
import { countAbsenceDays, expandAbsences } from '@/domain/workday';
import { ApiError } from './api';
import { ABSENCE_LABELS, fmtDate } from './format';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { plannedByDay } from './period';
import { listAbsences, isFrozenStatus, toAbsence, type AbsenceRow } from './repo';
import { listPublishedShifts } from './repo-v2';
import type { PeriodTerms } from './snapshot';

export interface VacationYear {
  year: number;
  entitlement: number;
  /** Approved days up to and including today. */
  taken: number;
  /** Approved days after today. */
  ahead: number;
  /** Days of requests nobody has decided yet. */
  requested: number;
  /** What is left when all requests are approved; below zero when more was booked than the contract gives. */
  left: number;
  sickDays: number;
}

/** Vacation of a calendar year as every page shows it. Closed months count with the days that were approved. */
export async function vacationYear(db: DbClient, org: OrgRow, user: UserRow, year: number, today: string): Promise<VacationYear> {
  const [from, to] = [`${year}-01-01`, `${year}-12-31`];
  const [rows, shifts, periods] = await Promise.all([
    // whole weeks, and an illness that began before New Year
    listAbsences(db, org.id, user.id, addDays(from, -7), addDays(to, 7)),
    listPublishedShifts(db, org.id, addDays(from, -7), addDays(to, 7), user.id),
    db.query<{ month: number; status: string; terms: PeriodTerms | null; days: Partial<Record<AbsenceType, number>> | null }>(`select month, status, terms, snapshot->'summary'->'absenceDays' as days from zt_periods where org_id = $1 and user_id = $2 and year = $3`, [org.id, user.id, year]),
  ]);
  const absences = rows.map(toAbsence);
  const plannedMinutes = plannedByDay(shifts);
  const rules = orgRules(org);
  const employment = userEmployment(user, rules);
  const out = { taken: 0, ahead: 0, requested: 0, sickDays: 0 };
  for (let month = 1; month <= 12; month++) {
    const period = periods.rows.find((p) => p.month === month);
    if (period && isFrozenStatus(period.status as never) && period.days) {
      out.taken += period.days.vacation ?? 0;
      out.sickDays += period.days.sick ?? 0;
      continue;
    }
    const terms = period?.terms ?? { rules, employment };
    const range = monthRange(year, month);
    const count = (a: string, b: string, includeRequested = false) => countAbsenceDays({ ...terms, absences, plannedMinutes, from: a, to: b, includeRequested });
    const whole = count(range.from, range.to);
    const past = today < range.from ? null : count(range.from, today < range.to ? today : range.to);
    out.taken += past?.vacation ?? 0;
    out.sickDays += past?.sick ?? 0;
    out.ahead += whole.vacation - (past?.vacation ?? 0);
    out.requested += count(range.from, range.to, true).vacation - whole.vacation;
  }
  const entitlement = employment.vacationDaysPerYear;
  return { year, entitlement, ...out, left: entitlement - out.taken - out.ahead - out.requested };
}

/** Working days that one absence takes, as if it were approved. */
export async function absenceLength(db: DbClient, org: OrgRow, user: UserRow, row: AbsenceRow): Promise<number> {
  const rules = orgRules(org);
  const shifts = await listPublishedShifts(db, org.id, addDays(row.date_from, -6), addDays(row.date_to, 6), user.id);
  return countAbsenceDays({ rules, employment: userEmployment(user, rules), absences: [{ ...toAbsence(row), status: 'approved' }], plannedMinutes: plannedByDay(shifts), from: row.date_from, to: row.date_to })[row.type];
}

/**
 * A day can be taken off once, or in two different halves. Sick leave may be reported whatever is planned; the
 * calculation decides which of the two counts (see workday.ts). The same goes for a request that is decided after
 * the person fell ill.
 */
export async function assertNoOverlap(db: DbClient, orgId: string, a: { id?: string; userId: string; dateFrom: string; dateTo: string; type: AbsenceType; halfDay: boolean }, mayRemove = true): Promise<void> {
  const others = (await listAbsences(db, orgId, a.userId, a.dateFrom, a.dateTo)).filter((r) => r.id !== a.id && r.status !== 'rejected' && !(a.type === 'sick' && r.type !== 'sick') && !(a.id && a.type !== 'sick' && r.type === 'sick'));
  const days = expandAbsences(others.map(toAbsence), true, a.dateFrom, a.dateTo);
  const portion = a.halfDay ? 0.5 : 1;
  for (let d = a.dateFrom; d <= a.dateTo; d = addDays(d, 1)) {
    if ((days.get(d) ?? []).reduce((s, x) => s + x.portion, 0) + portion <= 1) continue;
    const other = others.find((r) => r.date_from <= d && r.date_to >= d)!;
    const remove = other.status === 'requested' || mayRemove ? 'entferne zuerst den vorhandenen Eintrag' : 'bitte deine Führungskraft, den vorhandenen Eintrag zu entfernen';
    const way = a.type === 'sick' && other.type === 'sick' ? `Bei einer Verlängerung trage nur die zusätzlichen Tage ein, oder ${remove}.` : `Bitte wähle andere Tage oder ${remove}.`;
    throw new ApiError(409, `Am ${fmtDate(d)} ist bereits ${ABSENCE_LABELS[other.type]} ${other.status === 'approved' ? 'eingetragen' : 'beantragt'}. ${way}`);
  }
}
