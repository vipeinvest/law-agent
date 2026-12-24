import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { scrubPersonal } from './anonymise';
import { audit, type AuditActor } from './audit';

/** Löschkonzept – automatisierte Fristen (siehe deliverables/zeitly/04_Loesch_und_Aufbewahrungskonzept). */
export const RETENTION = {
  loginCodesHours: 24,
  sessionsDays: 90, // Anmeldeprotokoll
  mailLogDays: 365,
  importJobsDays: 365,
  recordsYears: 7, // § 132 BAO
};

export interface HousekeepingResult {
  loginCodes: number;
  sessions: number;
  mailLog: number;
  importJobs: number;
  files: number;
  anonymisedCleaned: number;
  autoAdopted: number;
  at: string;
}

export async function runHousekeeping(db: Db): Promise<HousekeepingResult> {
  const del = deleter(db);
  const loginCodes = await del(`delete from zt_login_codes where created_at < now() - ($1 || ' hours')::interval`, [String(RETENTION.loginCodesHours)]);
  await db.query(`delete from zt_rate_limits where resets_at < now()`);
  const sessions = await del(`delete from zt_sessions where expires_at < now() - interval '1 day' or last_seen_at < now() - ($1 || ' days')::interval`, [String(RETENTION.sessionsDays)]);
  const mailLog = await del(`delete from zt_mail_log where created_at < now() - ($1 || ' days')::interval`, [String(RETENTION.mailLogDays)]);
  const importJobs = await del(`delete from zt_import_jobs where created_at < now() - ($1 || ' days')::interval`, [String(RETENTION.importJobsDays)]);
  const files = await del(`delete from zt_files where deleted_at is not null`, []);
  let anonymisedCleaned = 0;
  try {
    anonymisedCleaned = await cleanAnonymised(db);
  } catch (e) {
    console.warn('[housekeeping] clean-up of anonymised people failed', e instanceof Error ? e.message : e);
  }
  let autoAdopted = 0;
  try {
    autoAdopted = (await (await import('./roster')).autoAdoptPlans(db)).created;
  } catch (e) {
    console.warn('[housekeeping] auto-adopt failed', e instanceof Error ? e.message : e);
  }
  return { loginCodes, sessions, mailLog, importJobs, files, anonymisedCleaned, autoAdopted, at: new Date().toISOString() };
}

export interface RetentionPreview {
  cutoffDate: string;
  formerEmployees: Array<{ id: string; name: string; email: string; endDate: string | null; entries: number; files: number; lastEntry: string | null }>;
  oldEntries: number;
  oldAbsences: number;
  oldAudit: number;
}

/** Vorschau Löschlauf: Daten, deren Aufbewahrungsfrist (7 Jahre nach Jahresende) abgelaufen ist. */
export async function retentionPreview(db: DbClient, orgId: string): Promise<RetentionPreview> {
  const cutoffYear = new Date().getUTCFullYear() - RETENTION.recordsYears - 1; // Frist läuft ab Ende des Jahres
  const cutoffDate = `${cutoffYear}-12-31`;
  const { rows: former } = await db.query<{ id: string; name: string; email: string; end_date: string | null; entries: number; files: number; last_entry: string | null }>(
    `select u.id, u.name, u.email, u.employment->>'endDate' as end_date,
            (select count(*) from zt_time_entries e where e.user_id = u.id)::int as entries,
            (select count(*) from zt_files f where f.user_id = u.id)::int as files,
            (select max(date)::text from zt_time_entries e where e.user_id = u.id) as last_entry
       from zt_users u where u.org_id = $1 and u.deleted_at is null and u.active = false
        and coalesce((u.employment->>'endDate')::date, u.updated_at::date) <= $2::date
        and u.email not like 'geloescht-%'`,
    [orgId, cutoffDate],
  );
  const count = async (sql: string) => (await db.query<{ n: number }>(sql, [orgId, cutoffDate])).rows[0]?.n ?? 0;
  return {
    cutoffDate,
    formerEmployees: former.map((f) => ({ id: f.id, name: f.name, email: f.email, endDate: f.end_date, entries: f.entries, files: f.files, lastEntry: f.last_entry })),
    oldEntries: await count(`select count(*)::int as n from zt_time_entries where org_id = $1 and date <= $2::date`),
    oldAbsences: await count(`select count(*)::int as n from zt_absences where org_id = $1 and date_to <= $2::date`),
    oldAudit: await count(`select count(*)::int as n from zt_audit_log where org_id = $1 and at <= ($2::date + interval '1 day')`),
  };
}

type Counter = (sql: string, params: unknown[]) => Promise<number>;
const deleter = (db: DbClient): Counter => async (sql, params) => (await db.query<{ n: number }>(`with d as (${sql} returning 1) select count(*)::int as n from d`, params)).rows[0]?.n ?? 0;

interface Person {
  id: string;
  org_id: string;
  name: string;
  email: string;
  personnel_no: string | null;
}
interface PurgeCounts {
  deletedFiles: number;
  deletedProfiles: number;
  deletedOnboardings: number;
  deletedSessions: number;
}

/**
 * Removes everything that is only there because of the person (documents, questionnaire, sessions) and clears
 * personal text in the records that stay. Time entries, absences and month figures are kept without a name.
 */
async function purgePerson(c: DbClient, p: Person): Promise<PurgeCounts> {
  const del = deleter(c);
  const counts = {
    deletedFiles: await del(`delete from zt_files where user_id = $1`, [p.id]),
    deletedProfiles: await del(`delete from zt_employee_profiles where user_id = $1`, [p.id]),
    deletedOnboardings: await del(`delete from zt_onboarding where user_id = $1`, [p.id]),
    deletedSessions: await del(`delete from zt_sessions where user_id = $1`, [p.id]),
  };
  await c.query(`delete from zt_timers where user_id = $1`, [p.id]);
  await c.query(`delete from zt_mail_log where org_id = $1 and to_email = $2`, [p.org_id, p.email]);
  await c.query(`update zt_time_entries set note = null where user_id = $1 and note is not null`, [p.id]);
  await c.query(`update zt_absences set note = null where user_id = $1 and note is not null`, [p.id]);
  await c.query(`update zt_shifts set note = null where user_id = $1 and note is not null`, [p.id]);
  await c.query(`update zt_periods set employee_note = null, submitted_ip = null where user_id = $1`, [p.id]);
  // the snapshot column arrives with a separate migration
  if ((await c.query(`select 1 from pg_attribute where attrelid = 'zt_periods'::regclass and attname = 'snapshot' and not attisdropped`)).rows.length) {
    const { rows } = await c.query<{ id: string; snapshot: unknown }>(`select id, snapshot from zt_periods where user_id = $1 and snapshot is not null`, [p.id]);
    for (const r of rows) await c.query(`update zt_periods set snapshot = $2::jsonb where id = $1`, [r.id, JSON.stringify(scrubPersonal(r.snapshot, [p.name, p.email, p.personnel_no ?? '']))]);
  }
  // audit log: the action and its time stay, the person does not
  await c.query(`update zt_audit_log set before = null, after = null where org_id = $1 and entity in ('user','profile') and entity_id = $2::text`, [p.org_id, p.id]);
  const strip = (col: string) => `case when jsonb_typeof(${col}) = 'object' then ${col} - '{note,employee_note,submitted_ip,snapshot}'::text[] else ${col} end`;
  await c.query(
    `update zt_audit_log set before = ${strip('before')}, after = ${strip('after')}
      where org_id = $1 and (actor_id = $2::uuid or before->>'user_id' = $2::text or after->>'user_id' = $2::text or (entity = 'period' and entity_id in (select id::text from zt_periods where user_id = $2::uuid)))`,
    [p.org_id, p.id],
  );
  await c.query(`update zt_audit_log set actor_email = null, ip = null where org_id = $1 and (actor_id = $2 or lower(actor_email) = $3)`, [p.org_id, p.id, p.email.toLowerCase()]);
  return counts;
}

/** Completes earlier runs: people who are already anonymised must not have documents or a questionnaire left. */
async function cleanAnonymised(db: Db): Promise<number> {
  const { rows } = await db.query<Person>(
    `select id, org_id, name, email, personnel_no from zt_users u
      where email like 'geloescht-%@anonym.invalid' and deleted_at is not null
        and (exists (select 1 from zt_files where user_id = u.id) or exists (select 1 from zt_employee_profiles where user_id = u.id)
          or exists (select 1 from zt_onboarding where user_id = u.id) or exists (select 1 from zt_sessions where user_id = u.id))`,
  );
  for (const p of rows) await db.tx((c) => purgePerson(c, p));
  return rows.length;
}

export interface RetentionResult extends PurgeCounts {
  deletedEntries: number;
  deletedAbsences: number;
  deletedAudit: number;
  anonymized: number;
  cutoffDate: string;
}

/** Löschlauf: Buchungen/Abwesenheiten/Protokoll vor dem Stichtag löschen; ausgeschiedene Mitarbeiter anonymisieren und ihre Unterlagen löschen. Alles oder nichts. */
export async function runRetention(db: Db, orgId: string, actor: AuditActor): Promise<RetentionResult> {
  return db.tx(async (c) => {
    const { cutoffDate, formerEmployees } = await retentionPreview(c, orgId);
    const del = deleter(c);
    const result: RetentionResult = {
      deletedEntries: await del(`delete from zt_time_entries where org_id = $1 and date <= $2::date`, [orgId, cutoffDate]),
      deletedAbsences: await del(`delete from zt_absences where org_id = $1 and date_to <= $2::date`, [orgId, cutoffDate]),
      deletedAudit: await del(`delete from zt_audit_log where org_id = $1 and at <= ($2::date + interval '1 day')`, [orgId, cutoffDate]),
      deletedFiles: 0,
      deletedProfiles: 0,
      deletedOnboardings: 0,
      deletedSessions: 0,
      anonymized: 0,
      cutoffDate,
    };
    await c.query(`delete from zt_periods where org_id = $1 and make_date(year, month, 1) <= $2::date`, [orgId, cutoffDate]);
    for (const f of formerEmployees) {
      const { rows } = await c.query<Person>(`select id, org_id, name, email, personnel_no from zt_users where id = $1 for update`, [f.id]);
      const counts = await purgePerson(c, rows[0]);
      for (const k of Object.keys(counts) as Array<keyof PurgeCounts>) result[k] += counts[k];
      await c.query(`update zt_users set name = 'Ehemalige:r Mitarbeiter:in', email = 'geloescht-' || substr(md5(id::text), 1, 12) || '@anonym.invalid', personnel_no = null, employment = '{}'::jsonb, manager_id = null, invited_at = null, last_login_at = null, consent_at = null, updated_at = now(), deleted_at = now() where id = $1`, [f.id]);
      result.anonymized++;
    }
    await audit(c, actor, orgId, 'retention.run', 'org', orgId, null, result);
    return result;
  });
}
