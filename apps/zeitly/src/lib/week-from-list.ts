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
  /** What is done then, as the plan says it. */
  note: z.string().trim().min(1).max(60).optional(),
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
  /** Days left out … */
  left: number;
  /** … for these reasons. */
  why?: string[];
}

const WHY = ['nicht beschäftigt', 'Feiertag', 'abwesend', 'schon geplant', 'Monat abgeschlossen', 'über 12 Stunden'];
/** Somebody has to do something about these. */
const NAMED = ['nicht beschäftigt', 'über 12 Stunden'];
const few = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} und ${names.length - 3} weitere` : names.join(', '));
const from = (x: ListedTime) => Number(x.start.slice(0, 2)) * 60 + Number(x.start.slice(3));
/** A night ends on the next day. */
const to = (x: ListedTime) => Number(x.end.slice(0, 2)) * 60 + Number(x.end.slice(3)) + (x.end <= x.start ? 1440 : 0);
const net = (x: ListedTime) => to(x) - from(x) - x.breakMinutes;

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
    const byDay = new Map<string, typeof listed>();
    for (const x of listed) byDay.set(`${x.user_id} ${x.date}`, [...(byDay.get(`${x.user_id} ${x.date}`) ?? []), x]);
    for (const x of listed) {
      if (x.start === x.end || net(x) <= 0) throw new ApiError(400, 'Beginn, Ende und Pause ergeben keine Schicht.');
      if (byDay.get(`${x.user_id} ${x.date}`)!.some((y) => y !== x && from(y) < to(x) && from(x) < to(y))) throw new ApiError(400, 'Zeiten einer Person überschneiden sich.');
    }
    const whole = new Map<string, number>();
    for (const x of listed) whole.set(`${x.user_id} ${x.date}`, (whole.get(`${x.user_id} ${x.date}`) ?? 0) + net(x));
    const why = new Map<string, Set<string>>();
    const because = (reason: string, x: (typeof listed)[number]) => why.set(reason, (why.get(reason) ?? new Set()).add(team.get(x.user_id)!.name));
    const wanted = listed.filter((x) => {
      const reason =
        (!isEmployed(userEmployment(team.get(x.user_id)!, orgRules(s.org)), x.date) && 'nicht beschäftigt')
        || ((holidays.get(x.date)?.factor ?? 0) >= 1 && 'Feiertag')
        || (off.some((a) => a.user_id === x.user_id && a.date_from <= x.date && a.date_to >= x.date) && 'abwesend')
        || (planned.has(`${x.user_id} ${x.date}`) && 'schon geplant')
        || (whole.get(`${x.user_id} ${x.date}`)! > 720 && 'über 12 Stunden');
      if (reason) because(reason, x);
      return !reason;
    });
    const { open } = await splitByLock(c, s, wanted, undefined, true);
    for (const x of wanted) if (!open.includes(x)) because('Monat abgeschlossen', x);
    // one statement: a plan of two hundred people has thousands of shifts
    if (open.length)
      await c.query(
        `insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, created_by, note)
         select $1, x.user_id, x.date, x.start_time, x.end_time, x.break_minutes, $7, $8, x.note from unnest($2::uuid[], $3::date[], $4::text[], $5::text[], $6::int[], $9::text[]) as x(user_id, date, start_time, end_time, break_minutes, note)`,
        [s.org.id, open.map((x) => x.user_id), open.map((x) => x.date), open.map((x) => x.start), open.map((x) => x.end), open.map((x) => x.breakMinutes), orgPlaces(s.org).standard, s.user.id, open.map((x) => x.note ?? null)],
      );
    const result: WeekFromList = { monday, added: open.length, left: listed.length - open.length, ...(why.size && { why: WHY.filter((w) => why.has(w)).map((w) => (NAMED.includes(w) ? `${w} (${few([...why.get(w)!])})` : w)) }) };
    await audit(c, actor, s.org.id, 'shift.from_list', 'shift', null, null, { ...result, people: people.length });
    return result;
  }));
}
