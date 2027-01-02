import 'server-only';
import type { DbClient } from '@/db/client';
import { monthRange } from '@/domain/time';
import { fmtH, MONTHS } from './format';
import { isForgotten } from './open-points';
import { listEntriesOf, listOrgAbsences, recordsTime, type TimerRow } from './repo';
import type { OrgRow, UserRow } from './org';
import { evaluateMonth } from './period';
import { listShifts } from './repo-v2';
import { netOf, workOf } from './work-ahead';

/** Minutes of a month for somebody who may only work so many, usually because of the earnings limit of § 5 ASVG. */
export interface MonthLoad {
  /** Worked, and paid days off. */
  done: number;
  /** What is left of the shifts, drafts as well, and the clock that is running. */
  ahead: number;
  limit: number;
}

/** How far over the limit the month ends, with `more` minutes on top. */
export const overLimit = (x: MonthLoad, more = 0): number => Math.max(0, x.done + x.ahead + more - x.limit);
/** "kommt im Februar auf 43:30 h, höchstens 40:00 h sind vereinbart" */
export const limitText = (x: MonthLoad, ym: string, more = 0): string => `kommt im ${MONTHS[Number(ym.slice(5, 7)) - 1]} auf ${fmtH(x.done + x.ahead + more)}, höchstens ${fmtH(x.limit)} sind vereinbart`;

/** Only for people whose contract has such a limit. */
export async function monthLoads(db: DbClient, org: OrgRow, people: UserRow[], ym: string): Promise<Map<string, MonthLoad>> {
  const limited = people.filter((u) => u.employment?.maxMonthMinutes && recordsTime(u));
  const out = new Map<string, MonthLoad>();
  if (!limited.length) return out;
  const [year, month] = [Number(ym.slice(0, 4)), Number(ym.slice(5, 7))];
  const { from, to } = monthRange(year, month);
  const ids = limited.map((u) => u.id);
  const at = {
    shifts: (await listShifts(db, org.id, from, to)).filter((x) => x.user_id && ids.includes(x.user_id)),
    absences: await listOrgAbsences(db, org.id, from, to, 'approved'),
    entries: await listEntriesOf(db, org.id, ids, from, to),
    timers: (await db.query<TimerRow>(`select * from zt_timers where org_id = $1 and user_id = any($2::uuid[])`, [org.id, ids])).rows.filter((t) => !isForgotten(t)),
  };
  for (const u of limited) {
    const { days } = await evaluateMonth(db, org, u, year, month, 0, null, { average: false });
    const left: Record<string, number> = {};
    for (const e of workOf(org, u, at)) if (/^(plan-|clock$)/.test(e.id) && e.date >= from && e.date <= to) left[e.date] = (left[e.date] ?? 0) + netOf(e);
    // half a day off is paid already and takes its part of the shift; a holiday is paid on top of the work
    const ahead = days.reduce((sum, d) => sum + Math.max(0, (left[d.date] ?? 0) - (d.isHoliday ? 0 : d.creditMinutes)), 0);
    out.set(u.id, { done: days.reduce((sum, d) => sum + d.workedMinutes + d.creditMinutes, 0), ahead, limit: u.employment!.maxMonthMinutes! });
  }
  return out;
}
