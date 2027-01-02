import 'server-only';
import type { DbClient } from '@/db/client';
import { addDays, toISODate } from '@/domain/time';
import { openAtMost } from '@/domain/vacation';
import type { Session } from './auth';
import { hourlyRate, laborCosts } from './departments';
import { orgRules, userEmployment, type UserRow } from './org';
import { listUsers, recordsTime } from './repo';
import { vacationYears } from './vacation';

export interface MissingDetails {
  id: string;
  name: string;
  /** Needs a number for payroll. */
  number: boolean;
  /** Vacation of this year without what was open before; `perYear` as in the contract. Not asked of owners who just look after the app, nor of whoever is hired for single days. */
  vacation: { perYear: number; /** What is open without any vacation so far, by the year it is entered for; only of people hired not long ago. */ most: Record<string, number>; /** The first vacation that is entered: what is open after it is less than that. */ taken: string | null } | null;
}

/** Whose hours cost nothing on the page of costs, because nobody has said what they cost: the team of today, and whoever had hours in `span`. An admin cannot change `owners`. */
export async function withoutRate(db: DbClient, s: Session, span?: { from: string; to: string }): Promise<{ people: Array<{ id: string; name: string }>; owners: string[] }> {
  const there = new Set(span ? (await laborCosts(db, s.org, span.from, span.to, toISODate(new Date(), s.org.time_zone))).unrated.map((p) => p.id) : []);
  const open = (await listUsers(db, s.org.id, { includeInactive: true })).filter((u) => hourlyRate(u) === null && (there.has(u.id) || (u.active && isStaff(u) && recordsTime(u))));
  const mine = (u: UserRow) => u.role !== 'owner' || s.user.role === 'owner';
  return { people: open.filter(mine).map((u) => ({ id: u.id, name: u.name })), owners: open.filter((u) => !mine(u)).map((u) => u.name) };
}

const isStaff = (u: UserRow) => u.role !== 'payroll';
/** Access may end before the last payslip is written. */
const justLeft = (u: UserRow, today: string) => !u.active && !!u.employment?.endDate && u.employment.endDate >= addDays(today, -92);
/** Whoever records no time is in payroll only by name. */
export const needsNumber = (u: UserRow) => isStaff(u) && !u.personnel_no?.trim() && u.employment?.recordsTime !== false;

/** People for whom payroll or the vacation account still lacks something. An admin cannot change owners. */
export async function missingDetails(db: DbClient, s: Session): Promise<MissingDetails[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const [year, rules] = [Number(today.slice(0, 4)), orgRules(s.org)];
  const most = (u: UserRow) => Object.fromEntries([year - 1, year, year + 1].flatMap((y) => ((days) => (days === null ? [] : [[y, days]]))(openAtMost(userEmployment(u, rules), y, rules))));
  const users = (await listUsers(db, s.org.id, { includeInactive: true })).filter((u) => isStaff(u) && (u.active || justLeft(u, today)) && (u.role !== 'owner' || s.user.role === 'owner'));
  const accounts = await vacationYears(db, s.org, users, year, today);
  const { rows: first } = await db.query<{ user_id: string; day: string }>(`select user_id, to_char(min(date_from), 'YYYY-MM-DD') as day from zt_absences where org_id = $1 and type = 'vacation' and status <> 'rejected' group by user_id`, [s.org.id]);
  const taken = new Map(first.map((x) => [x.user_id, x.day]));
  return users
    .map((u) => {
      const v = accounts.get(u.id)!;
      return { id: u.id, name: u.name, number: needsNumber(u), vacation: u.active && !u.employment?.casual && !u.employment?.freelance && !v.start && v.carryOver === null && (u.role !== 'owner' || u.employment?.recordsTime !== false) ? { perYear: v.entitlement, most: most(u), taken: taken.get(u.id) ?? null } : null };
    })
    .filter((p) => p.number || p.vacation);
}
