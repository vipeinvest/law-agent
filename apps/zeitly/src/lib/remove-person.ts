import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { inTx, lockUsers } from './locks';
import { knownValues, scrubLog } from './maintenance';
import type { UserRow } from './org';

/** What an account may have before anybody has used it. Whatever else points to a person is a record and has to stay. */
const HARMLESS: Record<string, string> = {
  'zt_vacation_bookings.user_id': `kind = 'start'`,
  'zt_onboarding.user_id': 'true',
  'zt_shifts.user_id': 'published is null and deleted_at is not null',
  'zt_pins.user_id': 'true',
  'zt_join_links.user_id': 'true',
  'zt_user_qualifications.user_id': 'true',
  'zt_availability.user_id': 'true',
  'zt_pay_terms.user_id': 'true',
  'zt_contract_dates.user_id': 'true',
  // what was read, or handed over because old vacation may lapse, is proof
  'zt_notice_recipients.user_id': 'read_at is null and notice_id not in (select id from zt_notices where vacation_year is not null)',
};
/** Places where a person stands inside a record: in the published version of a shift that has moved since, and in an offer to take one over. */
const INSIDE = [`select published->>'userId' as id from zt_shifts where org_id = $1 and published->>'userId' = any($2::text[])`, `select offered->>'userId' as id from zt_shift_offers where org_id = $1 and offered->>'userId' = any($2::text[])`];
const WHY: Record<string, string> = {
  zt_time_entries: 'Zeiten',
  zt_timers: 'eine laufende Uhr',
  zt_absences: 'Abwesenheiten',
  zt_periods: 'eingereichte Monate',
  zt_shifts: 'Schichten im Dienstplan',
  zt_oncall: 'Tage im Plan der Rufbereitschaft',
  zt_casual_days: 'Tage, die bei der ÖGK angemeldet sind',
  zt_trips: 'eingetragene Fahrten',
  zt_journeys: 'eingetragene Dienstreisen',
  zt_expenses: 'eingetragene Auslagen',
  zt_work_slips: 'Arbeitsscheine',
  zt_vacation_bookings: 'Buchungen im Urlaubskonto',
  zt_employee_profiles: 'einen ausgefüllten Fragebogen',
  zt_files: 'hochgeladene Unterlagen',
  zt_documents: 'Dokumente',
  zt_payroll_questions: 'Rückfragen der Lohnverrechnung',
  zt_notice_recipients: 'Mitteilungen, die ein Nachweis sind',
  zt_users: 'ein Team, für das sie Führungskraft ist',
};

/** Reasons why the account has to stay, by person; whoever is missing here can be removed. */
export async function recordsOf(db: DbClient, orgId: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const { rows: users } = await db.query<Pick<UserRow, 'id' | 'last_login_at'> & { retention_hold: string | null }>(`select id, last_login_at, retention_hold from zt_users where org_id = $1 and id = any($2::uuid[])`, [orgId, ids]);
  for (const u of users) if (u.retention_hold || u.last_login_at) out.set(u.id, u.retention_hold ? 'Es gilt eine Löschsperre.' : 'Die Person hat sich schon angemeldet.');
  // a new address starts without a last login, the log still knows
  const { rows: acted } = await db.query<{ id: string }>(`select distinct actor_id as id from zt_audit_log where org_id = $1 and actor_id = any($2::uuid[])`, [orgId, ids]);
  for (const a of acted) if (!out.has(a.id)) out.set(a.id, 'Die Person hat die App schon benutzt.');
  if (users.every((u) => out.has(u.id))) return out;
  // asked of the database, so that a new table counts from its first day
  const { rows: refs } = await db.query<{ tab: string; col: string }>(
    `select r.relname as tab, a.attname as col from pg_constraint c join pg_class r on r.oid = c.conrelid join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.confrelid = 'zt_users'::regclass order by a.attname <> 'user_id', r.relname`,
  );
  for (const { tab, col } of refs) {
    // one reason is enough, and most people have one early
    const left = ids.filter((id) => !out.has(id));
    if (!left.length) break;
    const free = HARMLESS[`${tab}.${col}`];
    if (free === 'true') continue;
    const { rows } = await db.query<{ id: string }>(`select distinct "${col}" as id from "${tab}" where "${col}" = any($1::uuid[])${free ? ` and not (${free})` : ''}`, [left]);
    for (const r of rows) out.set(r.id, `Es gibt schon ${WHY[tab] ?? 'Einträge'}.`);
  }
  const left = ids.filter((id) => !out.has(id));
  if (left.length) for (const sql of INSIDE) for (const r of (await db.query<{ id: string }>(sql, [orgId, left])).rows) out.set(r.id, `Es gibt schon ${WHY.zt_shifts}.`);
  return out;
}

export interface Removal {
  removed: string[];
  kept: Array<{ id: string; name: string; reason: string }>;
}

/** Takes accounts away that were created by mistake. Anybody with records is kept, for them there is "deactivate" and the retention period. */
export async function removePeople(db: DbClient, s: Session, actor: AuditActor, ids: string[]): Promise<Removal> {
  if (ids.includes(s.user.id)) throw new ApiError(400, 'Du kannst dich nicht selbst entfernen.');
  return inTx(db, async (c) => {
    // new records of these people wait for the lock, and then find nobody
    await lockUsers(c, ids);
    const { rows: users } = await c.query<UserRow>(`select * from zt_users where org_id = $1 and id = any($2::uuid[]) and deleted_at is null order by name for update`, [s.org.id, ids]);
    if (users.some((u) => u.role === 'owner') && s.user.role !== 'owner') throw new ApiError(403, 'Inhaber-Konten können nur von Inhaber:innen geändert werden.');
    const reasons = await recordsOf(c, s.org.id, users.map((u) => u.id));
    const gone = users.filter((u) => !reasons.has(u.id));
    for (const u of gone) {
      const { rows: told } = await c.query<{ id: string }>(`delete from zt_notice_recipients where user_id = $1 returning notice_id as id`, [u.id]);
      if (told.length) await c.query(`delete from zt_notices n where id = any($1::uuid[]) and not exists (select 1 from zt_notice_recipients r where r.notice_id = n.id)`, [told.map((t) => t.id)]);
      const known = await knownValues(c, u);
      await c.query(`delete from zt_users where id = $1`, [u.id]);
      // the log keeps that there was an account and who removed it, not whose it was
      // somebody entered twice is still there once, and so are entries that mean the other account
      const { rows: others } = await c.query<{ v: string }>(`select lower(name) as v from zt_users where org_id = $1 union select lower(email) from zt_users where org_id = $1 and email is not null`, [s.org.id]);
      const mine = (list: string[]) => list.filter((x) => !others.some((o) => o.v === x.toLowerCase()));
      await scrubLog(c, u, { names: mine(known.names), emails: mine(known.emails) }, u.created_at);
      if (u.email) await c.query(`delete from zt_mail_log where org_id = $1 and lower(to_email) = lower($2) and not exists (select 1 from zt_users where org_id = $1 and lower(email) = lower($2))`, [s.org.id, u.email]);
      await audit(c, actor, s.org.id, 'user.remove', 'user', u.id, null, null);
    }
    return { removed: gone.map((u) => u.id), kept: users.filter((u) => reasons.has(u.id)).map((u) => ({ id: u.id, name: u.name, reason: reasons.get(u.id)! })) };
  });
}
