import 'server-only';
import type { DbClient } from '@/db/client';
import { monthRange } from '@/domain/time';
import { fmtH, MONTHS } from './format';
import { recordsTime, listOrgAbsences } from './repo';
import type { OrgRow, UserRow } from './org';
import { evaluateMonth, shiftMinutes } from './period';
import { listShifts } from './repo-v2';
import { isBooked } from './roster';

/** Minutes of a month for somebody who may only work so many, usually because of the earnings limit of § 5 ASVG. */
export interface MonthLoad {
  /** Worked, and paid days off. */
  done: number;
  /** Shifts that are not booked yet, drafts as well. */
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
  const shifts = await listShifts(db, org.id, from, to);
  const off = await listOrgAbsences(db, org.id, from, to, 'approved');
  for (const u of limited) {
    const { days } = await evaluateMonth(db, org, u, year, month, 0, null, { average: false });
    const mine = shifts.filter((x) => x.user_id === u.id);
    const ahead = mine.filter((x) => {
      const day = days.find((d) => d.date === x.date);
      const booked = (day?.entries ?? []).map((e) => ({ date: x.date, type: e.type, startAt: e.startAt, endAt: e.endAt }));
      return !x.adopted_entry_id && !isBooked(x, mine, booked, org.time_zone) && !off.some((a) => a.user_id === u.id && !a.half_day && a.date_from <= x.date && a.date_to >= x.date);
    });
    out.set(u.id, { done: days.reduce((sum, d) => sum + d.workedMinutes + d.creditMinutes, 0), ahead: ahead.reduce((sum, x) => sum + shiftMinutes(x.start_time, x.end_time, x.break_minutes), 0), limit: u.employment!.maxMonthMinutes! });
  }
  return out;
}
