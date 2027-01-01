import 'server-only';
import type { DbClient } from '@/db/client';
import type { EntryLocation } from '@/domain/types';
import { hasRole, type Session } from './auth';
import { listDepartments, worksFor } from './departments';
import { listOrgAbsences, listUsers } from './repo';
import { listPublishedShifts } from './repo-v2';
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
  const own = new Set(people.map((u) => u.id));
  const department = worksFor(s.org, await listDepartments(db, s.org.id));
  const { rows: given } = await db.query<{ shift_id: string }>(
    `select distinct o.shift_id from zt_shift_offers o join zt_shifts x on x.id = o.shift_id
     where o.org_id = $1 and (o.created_by = $2 or o.offered->>'userId' = any($5::text[])) and o.status = 'accepted' and x.date between $3::date - 14 and $4::date + 14`,
    [s.org.id, s.user.id, from, to, Array.from(own)],
  );
  const homes = new Map((await listUsers(db, s.org.id)).map((u) => [u.id, u.department_id]));
  const shifts = (await listPublishedShifts(db, s.org.id, from, to)).flatMap((x) => {
    if (own.has(x.user_id)) return [];
    const id = department(x);
    const here = id && mine.has(id) ? id : null;
    return (here && homes.get(x.user_id) !== here) || given.some((o) => o.shift_id === x.id) ? [{ ...x, department: here }] : [];
  });
  if (!shifts.length) return [];
  const { rows } = await db.query<{ id: string; name: string; active: boolean }>(`select id, name, active from zt_users where org_id = $1 and id = any($2::uuid[]) and deleted_at is null`, [s.org.id, shifts.map((x) => x.user_id)]);
  const absences = await listOrgAbsences(db, s.org.id, from, to, 'approved');
  return shifts.flatMap((x) => {
    const u = rows.find((r) => r.id === x.user_id);
    // who has left since was there
    return u && (u.active || isOver(x, s.org)) ? [{ id: x.id, userId: u.id, name: u.name, date: x.date, start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes, location: x.location, projectId: x.project_id, departmentId: x.department, away: !!offOn(absences, u.id, x.date) }] : [];
  });
}
