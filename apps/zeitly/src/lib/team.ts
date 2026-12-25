import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { hasRole, type Session } from './auth';
import type { UserRow } from './org';
import { recordsTime, visibleUsers } from './repo';

/**
 * Whose data a signed-in person may see and change. One place for every route and page:
 * - everybody: themselves
 * - managers: the people of their own team
 * - admins and owners: everybody in the company
 * - payroll: reads everybody in the company, changes nothing
 */
async function findPerson(db: DbClient, s: Session, userId: string): Promise<UserRow> {
  const user = (await visibleUsers(db, s.user, { includeInactive: true })).find((u) => u.id === userId);
  if (!user) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  return user;
}

/** The person a change is meant for (default: oneself). Refused for people the session may not manage. */
export async function assertCanManage(db: DbClient, s: Session, userId?: string): Promise<UserRow> {
  if (!userId || userId === s.user.id) return s.user;
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung für andere Mitarbeiter.');
  return findPerson(db, s, userId);
}

/** The person whose records are read (default: oneself); payroll reads everybody. */
export async function assertCanRead(db: DbClient, s: Session, userId?: string): Promise<UserRow> {
  if (userId && s.user.role === 'payroll' && userId !== s.user.id) return findPerson(db, s, userId);
  return assertCanManage(db, s, userId);
}

/** Who hears by mail what this person asks for or reports: their manager, or the admins when there is none to reach. */
export async function managersOf(db: DbClient, u: UserRow): Promise<Array<{ email: string; name: string }>> {
  const { rows } = await db.query<{ id: string; email: string; name: string }>(
    `select id, email, name from zt_users where org_id = $1 and active and deleted_at is null and email is not null and id <> $2 and (id = $3 or role in ('admin','owner')) order by created_at`,
    [u.org_id, u.id, u.manager_id],
  );
  const own = rows.filter((r) => r.id === u.manager_id);
  return (own.length ? own : rows).slice(0, 5);
}

/** The people a manager plans shifts for; the planner shows exactly these. */
export async function plannedPeople(db: DbClient, s: Session): Promise<UserRow[]> {
  return (await visibleUsers(db, s.user)).filter((u) => u.role !== 'payroll' && recordsTime(u));
}

/** Submitted months, absence requests and corrections waiting on the page "Freigaben" of this person. */
export async function waitingCount(db: DbClient, viewer: UserRow): Promise<number> {
  const ids = (await visibleUsers(db, viewer, { includeInactive: true })).map((u) => u.id);
  const { rows } = await db.query<{ n: number }>(
    `select (select count(*) from zt_periods where org_id = $1 and status = 'submitted' and user_id = any($2::uuid[]))::int
          + (select count(*) from zt_absences where org_id = $1 and status = 'requested' and deleted_at is null and user_id = any($2::uuid[]))::int
          + (select count(*) from zt_corrections c where org_id = $1 and status = 'open' and user_id = any($2::uuid[])
               and ($3 or (user_id <> $4 and requested_by is distinct from $4 and not exists (select 1 from zt_periods p where p.user_id = c.user_id and p.status in ('approved','exported')
                 and case when c.action = 'entry_update' then make_date(p.year, p.month, 1) in (date_trunc('month', c.date_from)::date, date_trunc('month', c.date_to)::date)
                          else make_date(p.year, p.month, 1) between date_trunc('month', c.date_from)::date and c.date_to end))))::int as n`,
    [viewer.org_id, ids, hasRole(viewer, 'admin'), viewer.id],
  );
  return rows[0]?.n ?? 0;
}

/** A project has to belong to the company; inactive ones stay allowed for corrections. */
export async function assertProject(db: DbClient, orgId: string, projectId: string | null | undefined): Promise<void> {
  if (!projectId) return;
  const { rows } = await db.query(`select 1 from zt_projects where org_id = $1 and id = $2`, [orgId, projectId]);
  if (!rows.length) throw new ApiError(400, 'Projekt nicht gefunden.');
}
