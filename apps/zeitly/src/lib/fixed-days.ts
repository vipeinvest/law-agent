import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { agreedOn, changeFrom, contractOn, describeDays } from '@/domain/contract';
import { isoDate } from '@/domain/fields';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { addDays, eachDay, isoWeekday, toISODate, weekStart } from '@/domain/time';
import type { Employment } from '@/domain/types';
import { dailyTargetMinutes, isEmployed } from '@/domain/workday';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { closedFrom, firstDay, whyNot } from './change-hours';
import { inTx, lockUsers } from './locks';
import { orgRules, userEmployment, type UserRow } from './org';
import { forLog } from './own-details';
import { listOrgAbsences } from './repo';
import { listShifts } from './repo-v2';
import { plannedPeople } from './team';

export const followRosterSchema = z.object({ /** The week they were seen in. */ monday: isoDate, ids: z.array(z.string().uuid()).min(1).max(400) });

export interface FixedDays {
  userId: string;
  name: string;
  /** Days of the contract. */
  days: string;
  why: string | null;
}

/** The hours to do come from the contract, on fixed days of the week. */
const hasFixedDays = (e: Employment) => e.targetMode !== 'plan' && !e.freelance && !e.casual && !e.gleitzeit && !e.weeks && e.weeklyMinutes > 0;

/** From when on the plan counts: the start of the time account where that is open and nothing has been booked since, otherwise this week. */
function startOf(s: Session, emp: Employment, monday: string, booked: boolean): string {
  const first = firstDay(toISODate(new Date(), s.org.time_zone));
  const start = emp.trackingStart;
  if (start && !booked && start >= first && start < monday) return start;
  return monday > first ? monday : first;
}

async function bookedBefore(db: DbClient, orgId: string, ids: string[], monday: string): Promise<Set<string>> {
  const { rows } = await db.query<{ user_id: string }>(`select distinct user_id from zt_time_entries where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and date < $3`, [orgId, ids, monday]);
  return new Set(rows.map((r) => r.user_id));
}

/**
 * People with fixed days in the contract who are in the plan on others: their account would count hours to do on days
 * they have off. A day that was moved once is no reason, so the last week they were in the plan has to look like that, too.
 */
export async function fixedDays(db: DbClient, s: Session, monday: string): Promise<FixedDays[]> {
  const rules = orgRules(s.org);
  const from = addDays(monday, -28);
  const sunday = addDays(monday, 6);
  const shifts = (await listShifts(db, s.org.id, from, sunday)).filter((x) => !x.removed);
  const people = (await plannedPeople(db, s)).filter((u) => shifts.some((x) => x.user_id === u.id && x.date >= monday));
  if (!people.length) return [];
  const absences = await listOrgAbsences(db, s.org.id, from, sunday);
  const free = holidayMap(yearsInRange(from, sunday), rules.extraHolidays);
  const found = people.flatMap((u) => {
    const emp = userEmployment(u, rules);
    if (!hasFixedDays(contractOn(emp, monday))) return [];
    const mine = new Set(shifts.filter((x) => x.user_id === u.id).map((x) => x.date));
    const differs = (week: string) => {
      const days = Array.from(eachDay(week, addDays(week, 6))).filter((d) => isEmployed(emp, d) && !free.has(d) && !absences.some((a) => a.user_id === u.id && a.date_from <= d && a.date_to >= d));
      const due = (d: string) => dailyTargetMinutes(contractOn(emp, d), isoWeekday(d)) > 0;
      return days.some((d) => mine.has(d) && !due(d)) && days.some((d) => !mine.has(d) && due(d));
    };
    const before = [...mine].filter((d) => d < monday).sort().at(-1);
    return differs(monday) && (!before || differs(weekStart(before))) ? [{ u, emp }] : [];
  });
  if (!found.length) return [];
  const booked = await bookedBefore(db, s.org.id, found.map((x) => x.u.id), monday);
  const out: FixedDays[] = [];
  for (const { u, emp } of found) {
    const start = startOf(s, emp, monday, booked.has(u.id));
    out.push({ userId: u.id, name: u.name, days: describeDays([...contractOn(emp, monday).workDays].sort()), why: whyNot(s, u, emp, start, await closedFrom(db, s.org.id, start)) });
  }
  return out;
}

/** From then on the hours to do come from the plan; the agreed hours and the vacation stay. All of them or nobody. */
export async function followRoster(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof followRosterSchema>): Promise<number> {
  const rules = orgRules(s.org);
  const ids = [...new Set(b.ids)];
  const monday = weekStart(b.monday);
  return inTx(db, async (c) => {
    await lockUsers(c, ids);
    const { rows } = await c.query<UserRow>(`select * from zt_users where org_id = $1 and id = any($2::uuid[]) and active and deleted_at is null order by name for update`, [s.org.id, ids]);
    if (rows.length < ids.length) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
    const booked = await bookedBefore(c, s.org.id, ids, monday);
    for (const u of rows) {
      const emp = userEmployment(u, rules);
      const start = startOf(s, emp, monday, booked.has(u.id));
      const was = agreedOn(emp, start);
      if (u.role === 'payroll' || emp.recordsTime === false || !hasFixedDays({ ...emp, ...was })) throw new ApiError(409, `Der Vertrag von ${u.name} wurde inzwischen geändert. Bitte die Seite neu laden.`);
      const why = whyNot(s, u, emp, start, await closedFrom(c, s.org.id, start));
      if (why) throw new ApiError(409, `${u.name}: ${why}.`);
      const employment = changeFrom(emp, { ...emp, targetMode: 'plan', dailyPattern: undefined }, start);
      const saved = await c.query<UserRow>(`update zt_users set employment = $3, updated_at = now() where org_id = $1 and id = $2 returning *`, [s.org.id, u.id, JSON.stringify(employment)]);
      await audit(c, actor, s.org.id, 'user.update', 'user', u.id, forLog(u), forLog(saved.rows[0]));
    }
    return rows.length;
  });
}
