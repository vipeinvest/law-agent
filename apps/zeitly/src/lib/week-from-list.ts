import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { clockTime, isoDate } from '@/domain/fields';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { addDays, weekStart } from '@/domain/time';
import { isEmployed } from '@/domain/workday';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { withDepartment } from './departments';
import { inTx, lockUsers } from './locks';
import { orgRules, userEmployment } from './org';
import { orgPlaces } from './places';
import { listOrgAbsences } from './repo';
import { listShifts } from './repo-v2';
import { splitByLock } from './roster';
import { plannedPeople } from './team';

/** The times a staff list has for each person, as the first week of the roster; the weeks after it are copied there. */

const listedTime = z.object({
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  start: clockTime,
  end: clockTime,
  breakMinutes: z.number().int().min(0).max(600),
});
export type ListedTime = z.infer<typeof listedTime>;
export const weekFromListSchema = z.object({
  /** Any day of the week. */
  date: isoDate,
  people: z.array(z.object({ userId: z.string().uuid(), times: z.array(listedTime).min(1).max(21) })).min(1).max(200),
});
export interface WeekFromList {
  monday: string;
  added: number;
  /** Left out: a holiday, a day off, a day that is planned already, before the first day or in a closed month. */
  left: number;
}

/** Drafts; nobody is told. A day on which the person has a shift already stays as it is, so a second click adds nothing. */
export async function weekFromList(db: DbClient, s: Session, actor: AuditActor, { date, people }: z.infer<typeof weekFromListSchema>): Promise<WeekFromList> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const monday = weekStart(date);
  const sunday = addDays(monday, 6);
  return withDepartment(() => inTx(db, async (c) => {
    const team = new Map((await plannedPeople(c, s)).map((u) => [u.id, u]));
    if (people.some((p) => !team.has(p.userId))) throw new ApiError(403, 'Keine Berechtigung.');
    await lockUsers(c, people.map((p) => p.userId));
    const planned = new Set((await listShifts(c, s.org.id, monday, sunday)).filter((x) => !x.removed).map((x) => `${x.user_id} ${x.date}`));
    const off = (await listOrgAbsences(c, s.org.id, monday, sunday, 'approved')).filter((a) => !a.half_day);
    const holidays = holidayMap(yearsInRange(monday, sunday), orgRules(s.org).extraHolidays);
    const listed = people.flatMap((p) => p.times.flatMap((t) => t.days.map((d) => ({ ...t, user_id: p.userId, date: addDays(monday, d - 1) }))));
    const wanted = listed.filter((x) =>
      !planned.has(`${x.user_id} ${x.date}`)
      && (holidays.get(x.date)?.factor ?? 0) < 1
      && !off.some((a) => a.user_id === x.user_id && a.date_from <= x.date && a.date_to >= x.date)
      && isEmployed(userEmployment(team.get(x.user_id)!, orgRules(s.org)), x.date));
    const { open } = await splitByLock(c, s, wanted, undefined, true);
    for (const x of open) await c.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`, [s.org.id, x.user_id, x.date, x.start, x.end, x.breakMinutes, orgPlaces(s.org).standard, s.user.id]);
    const result = { monday, added: open.length, left: listed.length - open.length };
    await audit(c, actor, s.org.id, 'shift.from_list', 'shift', null, null, { ...result, people: people.length });
    return result;
  }));
}
