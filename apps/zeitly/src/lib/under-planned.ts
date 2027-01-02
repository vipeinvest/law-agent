import 'server-only';
import type { DbClient } from '@/db/client';
import { contractOn } from '@/domain/contract';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { paysHoliday } from '@/domain/settlement';
import { addDays, eachDay, isoWeekday, weekStart } from '@/domain/time';
import { dailyTargetMinutes, isEmployed } from '@/domain/workday';
import type { Session } from './auth';
import { orgRules, userEmployment } from './org';
import { listOrgAbsences } from './repo';
import { listShifts } from './repo-v2';
import { shiftNetMinutes } from './roster';
import { plannedPeople } from './team';
import { offOn } from './work-ahead';

export interface UnderPlanned {
  userId: string;
  name: string;
  planned: number;
  /** What the contract asks for in this week, without holidays and approved days off. */
  target: number;
}
/** Less than this is no reason to say something. */
const SHORT = 60;

/**
 * People with agreed hours who have fewer in the plan of this week. They collect minus hours without having a say in it.
 * Only those who work by the roster: in the plan in two of these five weeks, or in the first week a company plans. Many
 * work without one and help out at times.
 */
export async function underPlanned(db: DbClient, s: Session, monday: string): Promise<UnderPlanned[]> {
  const rules = orgRules(s.org);
  const sunday = addDays(monday, 6);
  const shifts = (await listShifts(db, s.org.id, addDays(monday, -28), sunday)).filter((x) => !x.removed);
  const absences = await listOrgAbsences(db, s.org.id, monday, sunday, 'approved');
  const free = holidayMap(yearsInRange(monday, sunday), rules.extraHolidays);
  const firstWeek = !(await db.query(`select 1 from zt_shifts where org_id = $1 and deleted_at is null and user_id is not null and date < $2 limit 1`, [s.org.id, monday])).rows.length;
  return (await plannedPeople(db, s)).flatMap((u) => {
    const mine = shifts.filter((x) => x.user_id === u.id);
    if (new Set(mine.map((x) => weekStart(x.date))).size < (firstWeek ? 1 : 2)) return [];
    const emp = userEmployment(u, rules);
    let target = 0;
    for (const d of eachDay(monday, sunday)) {
      const contract = contractOn(emp, d);
      if (!isEmployed(emp, d) || (emp.trackingStart && d < emp.trackingStart) || contract.targetMode === 'plan' || contract.freelance) continue;
      let left = dailyTargetMinutes(contract, isoWeekday(d)) * (1 - (free.get(d)?.factor ?? 0));
      for (const a of absences.filter((x) => x.user_id === u.id && x.date_from <= d && x.date_to >= d)) left -= a.minutes ?? (a.half_day ? left / 2 : left);
      target += Math.max(0, left);
    }
    // a shift on a day off does not take place, and work on a holiday that is paid fills no account
    const counts = (d: string) => !offOn(absences, u.id, d) && !(free.get(d)?.statutory && paysHoliday(rules, emp.holidayRule, contractOn(emp, d).allIn, d));
    const planned = mine.filter((x) => x.date >= monday && counts(x.date)).reduce((sum, x) => sum + shiftNetMinutes(x), 0);
    return target - planned >= SHORT ? [{ userId: u.id, name: u.name, planned, target: Math.round(target) }] : [];
  });
}
