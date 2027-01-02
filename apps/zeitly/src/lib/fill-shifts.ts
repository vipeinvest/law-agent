import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { contractOn } from '@/domain/contract';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { addDays, eachDay, isoWeekday, weekStart } from '@/domain/time';
import { dailyTargetMinutes, isEmployed as employedOn } from '@/domain/workday';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { assertDepartment, listDepartments, worksFor } from './departments';
import { inTx, lockUsers } from './locks';
import { lockShifts, openShiftOf, openLike } from './open-shifts';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { shiftMinutes } from './period';
import { giveShift, isEmployed, isOver, judge, offersOf, stillOffered, surroundings } from './replacement';
import { listOrgAbsences, recordsTime, type AbsenceRow } from './repo';
import { listShifts, type ShiftRow } from './repo-v2';
import { getShift } from './roster';
import { plannedPeople } from './team';

/**
 * Open shifts find their people by themselves: one shift after the other goes to whoever fits best. Only people nothing
 * speaks against, up to the hours of their contract; the rest stays open for a decision. All of it is a draft.
 */

export const fillSchema = z.object({ id: z.string().uuid(), /** who may get it */ userIds: z.array(z.string().uuid()).max(5000) });
export const unfillSchema = z.object({ shifts: z.array(z.object({ id: z.string().uuid(), userId: z.string().uuid(), departmentId: z.string().uuid().nullable() })).min(1).max(500) });

/** What the contract asks for in this week, without the days off. */
function agreedMinutes(org: OrgRow, u: UserRow, monday: string, absences: AbsenceRow[]): number {
  const rules = orgRules(org);
  const emp = userEmployment(u, rules);
  const sunday = addDays(monday, 6);
  const free = holidayMap(yearsInRange(monday, sunday), rules.extraHolidays);
  let sum = 0;
  for (const d of eachDay(monday, sunday)) {
    if (!employedOn(emp, d)) continue;
    const contract = contractOn(emp, d);
    // for whoever works by the roster alone a holiday is a day like any other, until it is planned
    let left = dailyTargetMinutes(contract, isoWeekday(d)) * (contract.targetMode === 'plan' ? 1 : 1 - (free.get(d)?.factor ?? 0));
    for (const a of absences.filter((x) => x.user_id === u.id && x.date_from <= d && x.date_to >= d)) left -= a.minutes ?? (a.half_day ? left / 2 : left);
    sum += Math.max(0, left);
  }
  return Math.round(sum);
}

export interface Fillable {
  userId: string;
  name: string;
  /** Hours of the contract in this week that are not planned yet. */
  left: number;
  /** Works by the roster; before there is one, everybody but those who lead. Others are only planned when ticked. */
  chosen: boolean;
}

export async function whoCanFill(db: DbClient, s: Session, day: string): Promise<Fillable[]> {
  const monday = weekStart(day);
  const sunday = addDays(monday, 6);
  const shifts = (await listShifts(db, s.org.id, addDays(monday, -28), sunday)).filter((x) => !x.removed);
  const absences = await listOrgAbsences(db, s.org.id, monday, sunday, 'approved');
  const first = !shifts.some((x) => x.date < monday);
  return (await plannedPeople(db, s))
    .filter((u) => recordsTime(u) && (isEmployed(s.org, u, monday) || isEmployed(s.org, u, sunday)))
    .flatMap((u) => {
      const contract = contractOn(userEmployment(u, orgRules(s.org)), sunday);
      if (!contract.weeklyMinutes) return [];
      const mine = shifts.filter((x) => x.user_id === u.id);
      const planned = mine.filter((x) => x.date >= monday).reduce((sum, x) => sum + shiftMinutes(x.start_time, x.end_time, x.break_minutes), 0);
      return [{ userId: u.id, name: u.name, left: Math.max(0, agreedMinutes(s.org, u, monday, absences) - planned), chosen: (first && u.role === 'employee') || contract.targetMode === 'plan' || mine.length > 0 }];
    })
    .sort(byName);
}

/** `ask`: it only works with something speaking against it, which is for a person to decide; `hours`: whoever could come has no hours left; `days`: they have that weekday off. */
export type Filled = { userId: string; name: string; /** what the shift was planned for, to take it back */ departmentId: string | null } | { userId: null; why: 'asked' | 'over' | 'ask' | 'days' | 'hours' | 'nobody' };

/** What is still open in these days. */
const openUntil = async (db: DbClient, orgId: string, from: string, to: string): Promise<ShiftRow[]> =>
  (await db.query<ShiftRow>(`select * from zt_shifts where org_id = $1 and user_id is null and deleted_at is null and date between $2 and $3`, [orgId, from, to])).rows;

/** Times that do not take turns: days and nights within a week are hard on people. */
const apart = (a: string, b: string) => {
  const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const d = Math.abs(min(a) - min(b));
  return Math.min(d, 1440 - d) > 240;
};

export async function fillShift(db: DbClient, s: Session, actor: AuditActor, { id, userIds }: z.infer<typeof fillSchema>): Promise<Filled> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const found = await openShiftOf(db, s, id);
  const departments = await listDepartments(db, s.org.id);
  const department = worksFor(s.org, departments)(found);
  const everybody = (await plannedPeople(db, s)).filter((u) => userIds.includes(u.id) && recordsTime(u) && isEmployed(s.org, u, found.date));
  const people = everybody.filter((u) => !department || u.department_id === department || u.employment?.anyDepartment);
  // whoever steps in everywhere may have a department of their own, which goes first
  const homes = new Set(people.flatMap((u) => (department && u.department_id && u.department_id !== department ? [u.department_id] : [])));
  const colleagues = everybody.filter((u) => homes.has(u.department_id ?? '') && !people.includes(u));
  return inTx(db, async (c) => {
    await lockUsers(c, people.map((u) => u.id));
    await lockShifts(c, s.org.id, [id]);
    const sh = await openShiftOf(c, s, id);
    if (isOver(sh, s.org)) return { userId: null, why: 'over' };
    // one question is good for every shift of the same kind: as many stay free as people can still agree
    const same = (await openLike(c, s.org.id, sh)).map((x) => x.id);
    const offers = (await offersOf(c, s.org.id, same)).filter((o) => stillOffered(o, sh));
    if (offers.filter((o) => o.status === 'open').length >= same.length) return { userId: null, why: 'asked' };
    const refused = new Set(offers.map((o) => o.user_id));
    const at = await surroundings(c, s.org, [...people, ...colleagues], sh, false);
    const monday = weekStart(sh.date);
    const approved = at.absences.filter((a) => a.status === 'approved');
    const judged = (u: UserRow) => ({ u, j: judge(s.org, u, sh, at), agreed: agreedMinutes(s.org, u, monday, approved) });
    const possible = people.filter((u) => !refused.has(u.id)).map(judged).filter((x) => x.j.fit !== 'no');
    // who agreed on Monday to Thursday has Friday off, unless it was planned in the weeks before
    const weekday = isoWeekday(sh.date);
    const theirDay = (x: (typeof possible)[number]) => {
      const contract = contractOn(userEmployment(x.u, orgRules(s.org)), sh.date);
      return contract.targetMode === 'plan' || x.j.wants || dailyTargetMinutes(contract, weekday) > 0 || at.shifts.some((k) => k.user_id === x.u.id && !k.removed && k.date < sh.date && isoWeekday(k.date) === weekday);
    };
    // five days of eight hours are a little more than 38.5; anything beyond would be extra hours nobody has decided on
    const length = shiftMinutes(sh.start_time, sh.end_time, sh.break_minutes);
    const left = (x: (typeof possible)[number]) => Math.max(0, x.agreed * 1.1 - x.j.weekMinutes + length);
    const open = department && people.some((u) => u.department_id !== department) ? await openUntil(c, s.org.id, sh.date, addDays(monday, 6)) : [];
    const openAt = (d: string) => open.filter((x) => worksFor(s.org, departments)(x) === d);
    const minutes = (list: ShiftRow[]) => list.reduce((sum, x) => sum + shiftMinutes(x.start_time, x.end_time, x.break_minutes), 0);
    const others = colleagues.map(judged);
    const neededAtHome = (x: (typeof possible)[number]) => {
      const home = x.u.department_id;
      if (!home || !homes.has(home)) return false;
      const waiting = openAt(home);
      const rest = [...possible, ...others].filter((o) => o.u.id !== x.u.id && o.u.department_id === home);
      const today = rest.filter((o) => o.j.fit !== 'no' && left(o) >= length).length;
      const need = minutes(waiting) - rest.reduce((sum, o) => sum + left(o), 0);
      return waiting.filter((w) => w.date === sh.date).length > today || (need > 0 && left(x) - length < need);
    };
    const free = possible.filter((x) => x.agreed > 0 && x.j.weekMinutes <= x.agreed * 1.1 && !neededAtHome(x));
    const week = (u: UserRow) => at.shifts.filter((x: ShiftRow) => x.user_id === u.id && !x.removed && weekStart(x.date) === monday);
    // how much of their week is over: on Thursday it is the last chance for somebody with Friday off
    const gone = (x: (typeof free)[number]) => {
      const contract = contractOn(userEmployment(x.u, orgRules(s.org)), sh.date);
      const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => contract.targetMode === 'plan' || d === weekday || dailyTargetMinutes(contract, d) > 0);
      return days.filter((d) => d < weekday).length / days.length;
    };
    // whoever knows the place may be some shifts ahead of the others, but not take everything
    const full = (x: (typeof free)[number]) => x.j.weekMinutes / x.agreed - gone(x) + (x.j.knowsPlace ? 0 : 0.4);
    // whoever steps in everywhere is for what a department can't do itself in the rest of the week
    const own = (x: { u: UserRow }) => !department || x.u.department_id === department;
    const alone = !!department && minutes(openAt(department)) <= possible.filter(own).reduce((sum, x) => sum + left(x), 0);
    const fit = free.filter((x) => x.j.fit === 'ok');
    const ranked = fit
      .filter(theirDay)
      .map((x) => ({ ...x, turns: week(x.u).some((k) => apart(k.start_time, sh.start_time)) }))
      .sort((a, b) => (alone ? Number(own(b)) - Number(own(a)) : 0) || Number(b.j.wants) - Number(a.j.wants) || Number(a.turns) - Number(b.turns) || full(a) - full(b) || byName(a.u, b.u));
    if (!ranked.length) return { userId: null, why: fit.length ? 'days' : free.length ? 'ask' : possible.length ? 'hours' : 'nobody' };
    const { u } = ranked[0];
    await giveShift(c, s, actor, sh, u, false, 'shift.fill');
    return { userId: u.id, name: u.name, departmentId: sh.department_id };
  });
}

/** Opens them again; whatever somebody has changed since or knows already stays as it is. */
export async function unfillShifts(db: DbClient, s: Session, actor: AuditActor, { shifts }: z.infer<typeof unfillSchema>): Promise<{ count: number }> {
  const mine = new Set((await plannedPeople(db, s)).map((u) => u.id));
  if (!hasRole(s.user, 'manager') || shifts.some((x) => !mine.has(x.userId))) throw new ApiError(403, 'Keine Berechtigung.');
  for (const d of new Set(shifts.map((x) => x.departmentId))) await assertDepartment(db, s.org.id, d);
  return inTx(db, async (c) => {
    await lockUsers(c, [...new Set(shifts.map((x) => x.userId))]);
    let count = 0;
    for (const x of shifts) {
      const before = await getShift(c, s.org.id, x.id);
      if (!before || before.user_id !== x.userId || before.status !== 'draft' || before.published || before.adopted_entry_id) continue;
      const { rows } = await c.query<ShiftRow>(`update zt_shifts set user_id = null, department_id = $3, updated_at = now() where org_id = $1 and id = $2 returning *`, [s.org.id, x.id, x.departmentId]);
      await audit(c, actor, s.org.id, 'shift.unfill', 'shift', x.id, before, rows[0]);
      count++;
    }
    return { count };
  });
}
