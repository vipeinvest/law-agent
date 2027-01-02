import 'server-only';
import type { DbClient } from '@/db/client';
import { employedWithin } from '@/domain/stays';
import type { EntryLocation } from '@/domain/types';
import { hasRole, type Session } from './auth';
import { listDepartments, worksFor } from './departments';
import { listOrgAbsences, listUsers, visibleUsers } from './repo';
import { listPublishedShifts } from './repo-v2';
import { orgRules, userEmployment } from './org';
import { isOver } from './replacement';
import { plannedPeople } from './team';
import { offOn } from './work-ahead';

/** A shift that somebody of another team works for a department of this manager. */
export interface Guest {
  /** of the shift */
  id: string;
  userId: string;
  name: string;
  date: string;
  start: string;
  end: string;
  breakMinutes: number;
  location: EntryLocation;
  projectId: string | null;
  /** null: the shift was given away by somebody of the team, without departments to go by */
  departmentId: string | null;
  /** The person is away that day; why is for their own manager. */
  away: boolean;
}

/**
 * Who comes from other teams on these days: from another department to a place that belongs to one of the manager's people,
 * or with a shift that was given away from there. As published, and only when and where; their own manager plans them. Admins have everybody in the plan.
 */
export async function guestsOf(db: DbClient, s: Session, from: string, to: string): Promise<Guest[]> {
  if (!hasRole(s.user, 'manager') || hasRole(s.user, 'admin')) return [];
  const people = await plannedPeople(db, s);
  const mine = new Set(people.map((u) => u.department_id));
  // those of the own team who have left are no guests either
  const own = new Set([...people, ...(await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => !u.active)].map((u) => u.id));
  const department = worksFor(s.org, await listDepartments(db, s.org.id));
  const { rows: given } = await db.query<{ shift_id: string }>(
    `select distinct o.shift_id from zt_shift_offers o join zt_shifts x on x.id = o.shift_id
     where o.org_id = $1 and (o.created_by = $2 or o.offered->>'userId' = any($5::text[])) and o.status = 'accepted' and x.date between $3::date - 14 and $4::date + 14`,
    [s.org.id, s.user.id, from, to, Array.from(own)],
  );
  const everybody = new Map((await listUsers(db, s.org.id, { includeInactive: true })).map((u) => [u.id, u]));
  const shifts = (await listPublishedShifts(db, s.org.id, from, to)).flatMap((x) => {
    if (own.has(x.user_id)) return [];
    const id = department(x);
    const here = id && mine.has(id) ? id : null;
    return (here && everybody.get(x.user_id)?.department_id !== here) || given.some((o) => o.shift_id === x.id) ? [{ ...x, department: here }] : [];
  });
  if (!shifts.length) return [];
  const absences = await listOrgAbsences(db, s.org.id, from, to, 'approved');
  return shifts.flatMap((x) => {
    const u = everybody.get(x.user_id);
    // who has left since was there, up to the last day of work
    return u && (u.active || (isOver(x, s.org) && employedWithin(userEmployment(u, orgRules(s.org)), x.date, x.date))) ? [{ id: x.id, userId: u.id, name: u.name, date: x.date, start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes, location: x.location, projectId: x.project_id, departmentId: x.department, away: !!offOn(absences, u.id, x.date) }] : [];
  });
}
