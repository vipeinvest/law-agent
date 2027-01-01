import 'server-only';
import type { DbClient } from '@/db/client';
import { contractOn, contractsBetween } from '@/domain/contract';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { contractAt, spells } from '@/domain/stays';
import { isoWeekday } from '@/domain/time';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';

/** Says for the time between two days whether somebody had a day off: by the roster where that sets the hours, else by contract and holidays. */
export async function daysOff(db: DbClient, org: OrgRow, users: UserRow[], from: string, to: string): Promise<(user: UserRow, date: string) => boolean> {
  const rules = orgRules(org);
  const contracts = new Map(users.map((u) => [u.id, userEmployment(u, rules)]));
  const onPlan = users.filter((u) => spells(contracts.get(u.id)!).some((x) => contractsBetween(x, from, to).some((c) => c.contract.targetMode === 'plan'))).map((u) => u.id);
  const { rows } = onPlan.length ? await db.query<{ user_id: string; date: string }>(`select distinct user_id, date from zt_shifts where org_id = $1 and user_id = any($2::uuid[]) and date between $3 and $4 and status = 'published' and deleted_at is null`, [org.id, onPlan, from, to]) : { rows: [] };
  const planned = new Set(rows.map((x) => `${x.user_id} ${x.date}`));
  const holidays = holidayMap(yearsInRange(from, to), rules.extraHolidays);
  return (user, date) => {
    const c = contractOn(contractAt(contracts.get(user.id)!, date), date);
    return c.targetMode === 'plan' ? !planned.has(`${user.id} ${date}`) : (holidays.get(date)?.factor ?? 0) >= 1 || !c.workDays.includes(isoWeekday(date));
  };
}
