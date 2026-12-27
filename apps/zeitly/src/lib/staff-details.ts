import 'server-only';
import type { DbClient } from '@/db/client';
import { addDays, toISODate } from '@/domain/time';
import type { Session } from './auth';
import { hourlyRate } from './departments';
import type { UserRow } from './org';
import { listUsers, recordsTime } from './repo';
import { vacationYears } from './vacation';

export interface MissingDetails {
  id: string;
  name: string;
  /** Needs a number for payroll. */
  number: boolean;
  /** Vacation of this year without what was open before; `perYear` as in the contract. Not asked of owners who just look after the app. */
  vacation: { perYear: number } | null;
}

/** Whose hours cost nothing on the page of costs, because nobody has said what they cost. An admin cannot change owners. */
export const withoutRate = async (db: DbClient, s: Session): Promise<Array<{ id: string; name: string }>> =>
  (await listUsers(db, s.org.id)).filter((u) => isStaff(u) && recordsTime(u) && hourlyRate(u) === null && (u.role !== 'owner' || s.user.role === 'owner')).map((u) => ({ id: u.id, name: u.name }));

const isStaff = (u: UserRow) => u.role !== 'payroll';
/** Access may end before the last payslip is written. */
const justLeft = (u: UserRow, today: string) => !u.active && !!u.employment?.endDate && u.employment.endDate >= addDays(today, -92);
/** Whoever records no time is in payroll only by name. */
export const needsNumber = (u: UserRow) => isStaff(u) && !u.personnel_no?.trim() && u.employment?.recordsTime !== false;

/** People for whom payroll or the vacation account still lacks something. An admin cannot change owners. */
export async function missingDetails(db: DbClient, s: Session): Promise<MissingDetails[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const users = (await listUsers(db, s.org.id, { includeInactive: true })).filter((u) => isStaff(u) && (u.active || justLeft(u, today)) && (u.role !== 'owner' || s.user.role === 'owner'));
  const accounts = await vacationYears(db, s.org, users, Number(today.slice(0, 4)), today);
  return users
    .map((u) => {
      const v = accounts.get(u.id)!;
      return { id: u.id, name: u.name, number: needsNumber(u), vacation: u.active && !v.start && v.carryOver === null && (u.role !== 'owner' || u.employment?.recordsTime !== false) ? { perYear: v.entitlement } : null };
    })
    .filter((p) => p.number || p.vacation);
}
