import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { addDays, toISODate } from '@/domain/time';
import { audit } from './audit';
import { inTx } from './locks';
import type { OrgRow, UserRow } from './org';
import { cancelOnboarding } from './repo-v2';

/** Days after the last day of work on which the access ends by itself; null: somebody has to end it by hand. */
export function accessDays(org: Pick<OrgRow, 'settings'>): number | null {
  const days = org.settings?.accessAfterLeaving;
  return typeof days === 'number' ? days : null;
}

export interface OpenAccess {
  id: string;
  name: string;
  role: UserRow['role'];
  endDate: string;
  /** The day on which it ends by itself, if it does. */
  until: string | null;
}

// the access of owners never ends by itself: nobody else could let them in again
const LEFT = `u.org_id = $1 and u.active and u.deleted_at is null and u.employment->>'endDate' < $2`;
/** Whether it already ended by itself once after this last day; who is let in again stays in. */
const ENDED = `exists (select 1 from zt_audit_log l where l.entity = 'user' and l.entity_id = u.id::text and l.action = 'user.access_ended' and l.after->>'endDate' = u.employment->>'endDate')`;

/** People whose last day is over and who can still sign in or clock in. */
export async function openAccess(db: DbClient, org: OrgRow, today: string): Promise<OpenAccess[]> {
  const days = accessDays(org);
  const { rows } = await db.query<{ id: string; name: string; role: UserRow['role']; end_date: string; ended: boolean }>(`select u.id, u.name, u.role, u.employment->>'endDate' as end_date, ${ENDED} as ended from zt_users u where ${LEFT} order by end_date, u.name`, [org.id, today]);
  return rows.sort((a, b) => a.end_date.localeCompare(b.end_date) || byName(a, b)).map((r) => ({ id: r.id, name: r.name, role: r.role, endDate: r.end_date, until: days === null || r.ended || r.role === 'owner' ? null : addDays(r.end_date, days + 1) }));
}

/** Signs a person out everywhere, for good: an address for the own calendar would otherwise go on without a login. */
export async function endLogins(db: DbClient, userId: string): Promise<void> {
  await db.query(`delete from zt_sessions where user_id = $1`, [userId]);
  await db.query(`delete from zt_calendar_links where user_id = $1`, [userId]);
  await db.query(`delete from zt_join_links where user_id = $1`, [userId]);
}

/** Ends the access of everybody whose time is over, in the companies that want that. Part of the housekeeping. */
export async function endAccess(db: Db, now = new Date()): Promise<number> {
  const { rows: orgs } = await db.query<Pick<OrgRow, 'id' | 'settings' | 'time_zone'>>(`select id, settings, time_zone from zt_orgs where jsonb_typeof(settings->'accessAfterLeaving') = 'number'`);
  let ended = 0;
  for (const org of orgs) {
    const before = addDays(toISODate(now, org.time_zone), -accessDays(org)!);
    ended += await inTx(db, async (c) => {
      const { rows } = await c.query<{ id: string; end_date: string }>(`update zt_users u set active = false, updated_at = now() where ${LEFT} and u.role <> 'owner' and not ${ENDED} returning u.id, u.employment->>'endDate' as end_date`, [org.id, before]);
      for (const u of rows) {
        await endLogins(c, u.id);
        await cancelOnboarding(c, org.id, u.id);
        await audit(c, { id: null, email: 'system', ip: null }, org.id, 'user.access_ended', 'user', u.id, { active: true }, { active: false, endDate: u.end_date });
      }
      return rows.length;
    });
  }
  return ended;
}
