import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { contractsBetween } from '@/domain/contract';
import { quarterHours, type QuarterHours } from '@/domain/extra-hours';
import { contractIn, spells } from '@/domain/stays';
import { monthRange, toISODate } from '@/domain/time';
import type { Session } from './auth';
import { together } from './batch';
import { orgRules, userEmployment, type UserRow } from './org';
import { extraWeeksOf, monthKey } from './period';
import { recordsTime, visibleUsersBetween } from './repo';

export interface PersonHours extends QuarterHours {
  userId: string;
  pn: string | null;
  name: string;
  /** Months approved before rosters counted extra hours from the contract on: these stand in none of their payslips. */
  uncounted: number;
}
export const quarterOf = (month: number) => Math.ceil(month / 3);
export function quarterRange(year: number, quarter: number): { from: string; to: string } {
  return { from: monthRange(year, quarter * 3 - 2).from, to: monthRange(year, quarter * 3).to };
}

/**
 * Part-time people with extra hours in a quarter. Who leaves in it is not in it: all open hours are settled with the
 * last month then, see leaving.ts.
 */
export async function extraHours(db: DbClient, s: Session, year: number, quarter: number, only: { userIds?: string[]; department?: string | null } = {}): Promise<PersonHours[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const { from, to } = quarterRange(year, quarter);
  if (from > today) return [];
  const rules = orgRules(s.org);
  // approved with another contract than today's
  const closed = await db.query<{ user_id: string }>(
    `select distinct user_id from zt_periods where org_id = $1 and make_date(year, month, 1) between $2 and $3 and (snapshot->'summary'->>'mehrarbeitMinutes')::numeric > 0`,
    [s.org.id, from, to],
  );
  const approved = new Set(closed.rows.map((r) => r.user_id));
  /** The months that nothing has settled yet: those of a job that ended in the quarter were settled with its last one. */
  const monthsOf = (u: UserRow) => [2, 1, 0].map((back) => quarter * 3 - back).filter((m) => ((end) => !end || end > to)(contractIn(userEmployment(u, rules), monthKey(year, m)).endDate));
  const users = (await visibleUsersBetween(db, s.user, from, to)).filter((u) => {
    if ((only.userIds && !only.userIds.includes(u.id)) || (only.department && u.department_id !== only.department)) return false;
    const emp = userEmployment(u, rules);
    if (!monthsOf(u).length) return false;
    return approved.has(u.id) || (recordsTime(u) && spells(emp).some((x) => contractsBetween(x, from, to).some((c) => c.contract.weeklyMinutes < rules.fullTimeWeeklyMinutes)));
  });
  const all = await together(db, users, async (d, u): Promise<PersonHours> => {
    const months = await Promise.all(monthsOf(u).map((m) => extraWeeksOf(d, s.org, u, year, m)));
    const sum = (k: 'uncounted' | 'paid' | 'paidCredit' | 'paidKept' | 'keptOvertime') => months.reduce((n, m) => n + m[k], 0);
    // credit that is paid out takes kept overtime first, only the rest can be extra hours
    const paid = sum('paid') + Math.max(0, sum('paidCredit') - Math.max(0, sum('keptOvertime') - sum('paidKept')));
    return { userId: u.id, pn: u.personnel_no, name: u.name, uncounted: sum('uncounted'), ...quarterHours(months.flatMap((m) => m.weeks), today, paid) };
  });
  return all.filter((p) => p.extra > 0).sort((a, b) => b.open - a.open || byName(a, b));
}
