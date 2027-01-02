import 'server-only';
import { byName } from '@/domain/by-name';
import { contractAt, contractIn } from '@/domain/stays';
import { overNewYear } from '@/domain/vacation';
import type { Db, DbClient } from '@/db/client';
import { KEPT_ALL_IN } from './all-in';
import { dropAdviserLinks } from './adviser';
import { deleteClosed } from './closing';
import { endAccess } from './access';
import { scrubKnown } from './anonymise';
import { fileSafe } from './export/common';
import { audit, type AuditActor } from './audit';
import { LAST_DAY } from './journeys';
import { lockUsers } from './locks';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { balanceAtStart, type HistoryCut } from './period';
import { anonymizeSnapshot } from './snapshot';
import { vacationYears } from './vacation';
import { dropOldYouthRecords } from './youth-register';

/** Löschkonzept – automatisierte Fristen (siehe deliverables/zeitly/04_Loesch_und_Aufbewahrungskonzept). */
export const RETENTION = {
  loginCodesHours: 24,
  signupsDays: 7, // Registrierungen, bestätigt oder nicht
  sessionsDays: 90, // Anmeldeprotokoll
  mailLogDays: 365,
  importJobsDays: 365,
  deputiesDays: 90, // Vertretungen nach dem letzten Tag; wer wen vertreten hat, steht im Protokoll
  contractDatesDays: 90, // erledigte Termine im Vertrag, und offene von Ausgetretenen nach ihrem Tag
  availabilityDays: 30, // Verfügbarkeiten nach dem letzten Tag, für den sie gelten
  shiftOffersDays: 90, // Anfragen, ob jemand einspringt, und Wünsche, eine Schicht abzugeben
  noticesDays: 3 * 365, // Mitteilungen und wer sie gelesen hat; Hinweise auf alten Urlaub so lange wie die Aufzeichnungen des Jahres
  clientActionsDays: 90, // Kennungen übertragener Offline-Stempelungen
  closedOrgsYears: 3, // Nachweis über gelöschte Firmen: Name und Tag
  openOrdersDays: 180, // nicht bestätigte Bestellungen nach dem Ende der Testphase
  recordsYears: 7, // § 132 BAO
};

export interface HousekeepingResult {
  loginCodes: number;
  signups: number;
  sessions: number;
  mailLog: number;
  importJobs: number;
  files: number;
  anonymisedCleaned: number;
  autoAdopted: number;
  accessEnded: number;
  companiesDeleted: number;
  at: string;
}

export async function runHousekeeping(db: Db): Promise<HousekeepingResult> {
  const del = deleter(db);
  const loginCodes = await del(`delete from zt_login_codes where created_at < now() - ($1 || ' hours')::interval`, [String(RETENTION.loginCodesHours)]);
  const signups = await del(`delete from zt_signups where created_at < now() - ($1 || ' days')::interval`, [String(RETENTION.signupsDays)]);
  await db.query(`delete from zt_rate_limits where resets_at < now()`);
  await db.query(`delete from zt_join_links where expires_at < now()`);
  const sessions = await del(`delete from zt_sessions where expires_at < now() - interval '1 day' or last_seen_at < now() - ($1 || ' days')::interval`, [String(RETENTION.sessionsDays)]);
  const mailLog = await del(`delete from zt_mail_log where created_at < now() - ($1 || ' days')::interval`, [String(RETENTION.mailLogDays)]);
  await db.query(`delete from zt_mail_log where template = 'signup_code' and created_at < now() - ($1 || ' days')::interval`, [String(RETENTION.signupsDays)]);
  const importJobs = await del(`delete from zt_import_jobs where created_at < now() - ($1 || ' days')::interval`, [String(RETENTION.importJobsDays)]);
  const files = await del(`delete from zt_files where deleted_at is not null`, []);
  let anonymisedCleaned = 0;
  try {
    anonymisedCleaned = await cleanAnonymised(db);
  } catch (e) {
    console.warn('[housekeeping] clean-up of anonymised people failed', e instanceof Error ? e.message : e);
  }
  await db.query(`delete from zt_client_actions where created_at < now() - ($1 || ' days')::interval`, [String(RETENTION.clientActionsDays)]);
  await db.query(`delete from zt_availability where date_to < current_date - $1::int`, [RETENTION.availabilityDays]);
  await db.query(`delete from zt_shift_offers where created_at < now() - ($1 || ' days')::interval and offered->>'date' < current_date::text`, [String(RETENTION.shiftOffersDays)]);
  await db.query(`delete from zt_shift_handovers where created_at < now() - ($1 || ' days')::interval and offered->>'date' < current_date::text`, [String(RETENTION.shiftOffersDays)]);
  await db.query(`delete from zt_shift_swaps where created_at < now() - ($1 || ' days')::interval and greatest(give->>'date', take->>'date') < current_date::text`, [String(RETENTION.shiftOffersDays)]);
  await db.query(
    `delete from zt_contract_dates d using zt_users u where u.id = d.user_id and u.retention_hold is null and (d.done_at < now() - ($1 || ' days')::interval
       or (d.due < current_date - $1::int and (not u.active or coalesce(u.employment->>'endDate', '9999') < current_date::text)))`,
    [RETENTION.contractDatesDays],
  );
  await db.query(`delete from zt_deputies where date_to < current_date - $1::int`, [RETENTION.deputiesDays]);
  await db.query(`delete from zt_notices where vacation_year is null and created_at < now() - ($1 || ' days')::interval`, [String(RETENTION.noticesDays)]);
  await db.query(`delete from zt_orders o using zt_orgs g where g.id = o.org_id and o.confirmed_at is null and g.trial_ends_at < now() - ($1 || ' days')::interval`, [String(RETENTION.openOrdersDays)]);
  await db.query(`delete from zt_closed_orgs where deleted_at < now() - ($1 || ' years')::interval`, [String(RETENTION.closedOrgsYears)]);
  let companiesDeleted = 0;
  try {
    companiesDeleted = await deleteClosed(db);
  } catch (e) {
    console.error('[housekeeping] deleting closed companies failed', e instanceof Error ? e.message : e);
  }
  await dropAdviserLinks(db);
  await dropOldYouthRecords(db);
  let autoAdopted = 0;
  try {
    autoAdopted = (await (await import('./roster')).autoAdoptPlans(db)).created;
  } catch (e) {
    console.warn('[housekeeping] auto-adopt failed', e instanceof Error ? e.message : e);
  }
  let accessEnded = 0;
  try {
    accessEnded = await endAccess(db);
  } catch (e) {
    console.warn('[housekeeping] ending access failed', e instanceof Error ? e.message : e);
  }
  try {
    const { settleSwaps } = await import('./swap-end');
    for (const org of (await db.query<OrgRow>(`select * from zt_orgs o where deleted_at is null and exists (select 1 from zt_shift_swaps w where w.org_id = o.id and w.status in ('open','agreed'))`)).rows) await settleSwaps(db, org);
  } catch (e) {
    console.warn('[housekeeping] ending shift swaps failed', e instanceof Error ? e.message : e);
  }
  return { loginCodes, signups, sessions, mailLog, importJobs, files, anonymisedCleaned, autoAdopted, accessEnded, companiesDeleted, at: new Date().toISOString() };
}

export interface RetentionPreview {
  cutoffDate: string;
  formerEmployees: Array<{ id: string; name: string; email: string | null; endDate: string | null; entries: number; files: number; lastEntry: string | null }>;
  oldEntries: number;
  oldAbsences: number;
  oldAudit: number;
  /** Payslips and yearly statements. */
  oldDocuments: number;
  /** Bonuses and allowances entered for payroll. */
  oldPayItems: number;
  /** Trips in the own vehicle, business journeys and expenses. */
  oldTrips: number;
  oldQuestions: number;
  /** People whose records stay whatever their age, not counted above. */
  held: Array<{ id: string; name: string; reason: string }>;
}

// the records of people with a hold; $1 is the company
const HELD = `(select id from zt_users where org_id = $1 and retention_hold is not null)`;
const FREE = `user_id not in ${HELD}`;
/** Log entries that are not about somebody with a hold and were not made by them. */
const FREE_LOG = `not exists (select 1 from zt_users h where h.org_id = $1 and h.retention_hold is not null and (l.actor_id = h.id or l.before->>'user_id' = h.id::text or l.after->>'user_id' = h.id::text
  or (l.entity in ('user','profile') and l.entity_id = h.id::text) or (l.entity = 'period' and l.entity_id in (select p.id::text from zt_periods p where p.user_id = h.id))))`;

/** A hold counts for the whole run or not at all. */
export const lockRetention = (c: DbClient, orgId: string) => c.query(`select 1 from zt_orgs where id = $1 for no key update`, [orgId]);

/** The last day of the years whose retention period is over: it runs from the end of the year. */
const cutoff = () => `${new Date().getUTCFullYear() - RETENTION.recordsYears - 1}-12-31`;

/** A salary counts until the next one follows it, or until no contract and no month that is kept needs it. */
const OLD_SALARY = `t.org_id = $1 and t.${FREE} and t.valid_from <= $2::date and (
  exists (select 1 from zt_pay_terms n where n.user_id = t.user_id and n.valid_from > t.valid_from and n.valid_from <= $2::date + 1)
  or (not exists (select 1 from zt_users u, jsonb_array_elements(coalesce(nullif(u.employment->'earlier', 'null'), '[]') || jsonb_build_array(u.employment)) e
        where u.id = t.user_id and e->>'allIn' = 'true' and coalesce((e->>'until')::date, 'infinity') > $2::date)
      and not exists (select 1 from zt_periods p where p.user_id = t.user_id and make_date(p.year, p.month, 1) > $2::date and ${KEPT_ALL_IN})))`;

/** The cut-off date if there is anything that the yearly run would delete, else null. */
export async function retentionDue(db: DbClient, orgId: string): Promise<string | null> {
  const date = cutoff();
  const { rows } = await db.query<{ due: boolean }>(
    `select exists (select 1 from zt_time_entries where org_id = $1 and date <= $2::date and ${FREE})
         or exists (select 1 from zt_absences where org_id = $1 and date_to <= $2::date and ${FREE})
         or exists (select 1 from zt_documents where org_id = $1 and month <= $2::date and ${FREE})
         or exists (select 1 from zt_pay_items where org_id = $1 and make_date(year, month, 1) <= $2::date and ${FREE})
         or exists (select 1 from zt_trips where org_id = $1 and date <= $2::date and ${FREE})
         or exists (select 1 from zt_journeys where org_id = $1 and ${LAST_DAY} <= $2::date and ${FREE})
         or exists (select 1 from zt_expenses where org_id = $1 and date <= $2::date and ${FREE})
         or exists (select 1 from zt_work_slips where org_id = $1 and date <= $2::date and ${FREE})
         or exists (select 1 from zt_payroll_questions where org_id = $1 and make_date(year, month, 1) <= $2::date and (user_id is null or ${FREE}))
         or exists (select 1 from zt_account_bookings where org_id = $1 and make_date(year, month, 1) <= $2::date and ${FREE})
         or exists (select 1 from zt_pay_terms t where ${OLD_SALARY})
         or exists (select 1 from zt_users u where ${FORMER}) as due`,
    [orgId, date],
  );
  return rows[0].due ? date : null;
}

/** People who left before the cut-off date and are not anonymised yet. */
const FORMER = `u.org_id = $1 and u.deleted_at is null and u.active = false and u.retention_hold is null
        and coalesce((u.employment->>'endDate')::date, u.updated_at::date) <= $2::date
        and coalesce(u.email, '') not like 'geloescht-%'`;

/** Vorschau Löschlauf: Daten, deren Aufbewahrungsfrist (7 Jahre nach Jahresende) abgelaufen ist. */
export async function retentionPreview(db: DbClient, orgId: string): Promise<RetentionPreview> {
  const cutoffDate = cutoff();
  const { rows: former } = await db.query<{ id: string; name: string; email: string | null; end_date: string | null; entries: number; files: number; last_entry: string | null }>(
    `select u.id, u.name, u.email, u.employment->>'endDate' as end_date,
            (select count(*) from zt_time_entries e where e.user_id = u.id)::int as entries,
            ((select count(*) from zt_files f where f.user_id = u.id) + (select count(*) from zt_documents d where d.user_id = u.id) + (select count(*) from zt_expenses e where e.user_id = u.id and e.content is not null))::int as files,
            (select max(date)::text from zt_time_entries e where e.user_id = u.id) as last_entry
       from zt_users u where ${FORMER}`,
    [orgId, cutoffDate],
  );
  const count = async (sql: string) => (await db.query<{ n: number }>(sql, [orgId, cutoffDate])).rows[0]?.n ?? 0;
  return {
    cutoffDate,
    formerEmployees: former.map((f) => ({ id: f.id, name: f.name, email: f.email, endDate: f.end_date, entries: f.entries, files: f.files, lastEntry: f.last_entry })),
    oldEntries: await count(`select count(*)::int as n from zt_time_entries where org_id = $1 and date <= $2::date and ${FREE}`),
    oldAbsences: await count(`select count(*)::int as n from zt_absences where org_id = $1 and date_to <= $2::date and ${FREE}`),
    oldAudit: await count(`select count(*)::int as n from zt_audit_log l where org_id = $1 and at <= ($2::date + interval '1 day') and ${FREE_LOG}`),
    oldDocuments: await count(`select count(*)::int as n from zt_documents where org_id = $1 and month <= $2::date and ${FREE}`),
    oldPayItems: await count(`select count(*)::int as n from zt_pay_items where org_id = $1 and make_date(year, month, 1) <= $2::date and ${FREE}`),
    oldTrips: (await count(`select count(*)::int as n from zt_trips where org_id = $1 and date <= $2::date and ${FREE}`)) + (await count(`select count(*)::int as n from zt_journeys where org_id = $1 and ${LAST_DAY} <= $2::date and ${FREE}`)) + (await count(`select count(*)::int as n from zt_expenses where org_id = $1 and date <= $2::date and ${FREE}`)),
    oldQuestions: await count(`select count(*)::int as n from zt_payroll_questions where org_id = $1 and make_date(year, month, 1) <= $2::date and (user_id is null or ${FREE})`),
    held: (await db.query<{ id: string; name: string; reason: string }>(`select id, name, retention_hold as reason from zt_users where org_id = $1 and deleted_at is null and retention_hold is not null order by name, id`, [orgId])).rows.sort(byName),
  };
}

/**
 * Remembers for everyone whose records are about to be deleted with which balance the first month left starts, so
 * that the time account goes on from there.
 */
async function keepBalances(db: DbClient, orgId: string, cutoffDate: string): Promise<void> {
  const { rows: users } = await db.query<UserRow>(
    `select u.* from zt_users u where u.org_id = $1 and u.deleted_at is null and u.retention_hold is null and (
       exists (select 1 from zt_periods p where p.user_id = u.id and make_date(p.year, p.month, 1) <= $2::date)
       or exists (select 1 from zt_time_entries e where e.user_id = u.id and e.date <= $2::date)
       or exists (select 1 from zt_absences a where a.user_id = u.id and a.date_to <= $2::date)
       or exists (select 1 from zt_vacation_bookings v where v.user_id = u.id and v.date <= $2::date))`,
    [orgId, cutoffDate],
  );
  if (!users.length) return;
  await lockUsers(db, users.map((u) => u.id));
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where id = $1`, [orgId]);
  const year = Number(cutoffDate.slice(0, 4)) + 1;
  for (const u of users) {
    const cut: HistoryCut = { year, month: 1, balance: await balanceAtStart(db, orgs[0], u, year, 1), openingBalance: contractIn(userEmployment(u, orgRules(orgs[0])), `${year}-01`).openingBalanceMinutes };
    await db.query(`update zt_users set history_cut = $2 where id = $1`, [u.id, JSON.stringify(cut)]);
  }
  // the vacation account goes on with the days of the first year that stays; without a start each year stands alone
  const first = `${year}-01-01`;
  const then = users.map((u) => ({ ...u, employment: contractAt(userEmployment(u, orgRules(orgs[0])), first) }));
  for (const [userId, v] of await vacationYears(db, orgs[0], then, year, first)) {
    const job = then.find((u) => u.id === userId)!.employment;
    const hired = job.startDate;
    if (v.carryOver === null || (hired && hired >= first)) continue; // no account, one that starts later, or one that already starts here
    await db.query(`insert into zt_vacation_bookings (org_id, user_id, kind, date, days, note) values ($1,$2,'start',$3,$4,'Übertrag aus gelöschten Jahren')`, [orgId, userId, first, v.available - v.corrections - (overNewYear(job) ? v.after : 0)]); // such a job has one share for both years
  }
  await db.query(`delete from zt_vacation_bookings where org_id = $1 and date < $2::date and ${FREE}`, [orgId, first]);
  // an earlier time with the company goes with its records
  const late = `from jsonb_array_elements(employment->'stays') with ordinality t(stay, n) where stay->>'endDate' > $2`;
  await db.query(`update zt_users set employment = jsonb_set(employment, '{stays}', coalesce((select jsonb_agg(stay order by n) ${late}), '[]'::jsonb)) where org_id = $1 and id = any($3::uuid[]) and jsonb_array_length(employment->'stays') > (select count(*) ${late})`, [orgId, cutoffDate, users.map((u) => u.id)]);
}

type Counter = (sql: string, params: unknown[]) => Promise<number>;
const deleter = (db: DbClient): Counter => async (sql, params) => (await db.query<{ n: number }>(`with d as (${sql} returning 1) select count(*)::int as n from d`, params)).rows[0]?.n ?? 0;

interface Person {
  id: string;
  org_id: string;
  name: string;
  email: string | null;
  personnel_no: string | null;
}
interface PurgeCounts {
  deletedFiles: number;
  deletedProfiles: number;
  deletedOnboardings: number;
  deletedSessions: number;
}

const ANONYMOUS = `email like 'geloescht-%@anonym.invalid'`;
/** Free text in log entries */
const TEXT_KEYS = `'{note,decision_note,employee_note,submitted_ip,countersigned_ip,snapshot,reason}'::text[]`;

/** Names and e-mail addresses of the person, earlier ones included as far as the log still has them. */
export async function knownValues(c: DbClient, p: Omit<Person, 'personnel_no'>): Promise<{ emails: string[]; names: string[] }> {
  const { rows } = await c.query<{ name: string | null; email: string | null }>(
    `select distinct v->>'name' as name, lower(v->>'email') as email from zt_audit_log a cross join lateral (values (a.before), (a.after)) x(v)
      where a.org_id = $1 and a.entity = 'user' and a.entity_id = $2::text and jsonb_typeof(v) = 'object'
      union select $3::text, lower($4::text)`,
    [p.org_id, p.id, p.name, p.email],
  );
  const real = (s: string | null): s is string => !!s && !s.startsWith('Ehemalige:r ') && !s.endsWith('@anonym.invalid');
  return { emails: [...new Set(rows.map((r) => r.email).filter(real))], names: [...new Set(rows.map((r) => r.name).filter(real))] };
}

/** Audit log: the action and its time stay, the person does not. `since`: nothing older can mention them. */
export async function scrubLog(c: DbClient, p: Pick<Person, 'id' | 'org_id'>, { emails, names }: { emails: string[]; names: string[] }, since: string | Date = '1970-01-01'): Promise<void> {
  await c.query(`update zt_audit_log set before = null, after = null where org_id = $1 and entity in ('user','profile') and entity_id = $2::text`, [p.org_id, p.id]);
  await c.query(`update zt_audit_log set before = null, after = null where org_id = $1 and entity = 'qualification' and $2::text in (before->>'user_id', after->>'user_id')`, [p.org_id, p.id]);
  const strip = (col: string) => `case when jsonb_typeof(${col}) = 'object' then ${col} - ${TEXT_KEYS} else ${col} end`;
  await c.query(
    `update zt_audit_log set before = ${strip('before')}, after = ${strip('after')}
      where org_id = $1 and (actor_id = $2::uuid or before->>'user_id' = $2::text or after->>'user_id' = $2::text or (entity = 'period' and entity_id in (select id::text from zt_periods where user_id = $2::uuid)))`,
    [p.org_id, p.id],
  );
  // entries about something else that mention the person, e.g. in a reason or a file name
  const mentions = [...names, ...names.map(fileSafe), ...emails].filter((v) => v.length > 5);
  const { rows: mentioned } = await c.query<{ id: number; before: unknown; after: unknown }>(
    `select id, before, after from zt_audit_log where org_id = $1 and entity not in ('user','profile','org','project','api_key')
        and at >= $3::timestamptz and exists (select 1 from unnest($2::text[]) v where position(lower(v) in lower(coalesce(before::text, '') || coalesce(after::text, ''))) > 0)`,
    [p.org_id, mentions, since],
  );
  const scrubbed = (v: unknown) => (v == null ? null : JSON.stringify(scrubKnown(v, mentions)));
  for (const r of mentioned) await c.query(`update zt_audit_log set before = $2::jsonb, after = $3::jsonb where id = $1`, [r.id, scrubbed(r.before), scrubbed(r.after)]);
  // failed logins have no actor, only the address that was entered
  await c.query(
    `update zt_audit_log set actor_email = null, ip = null
      where org_id = $1 and (actor_id = $2::uuid or (actor_id is null and ((entity = 'user' and entity_id = $2::text and action = 'login.failed') or lower(actor_email) = any($3::text[]))))`,
    [p.org_id, p.id, emails],
  );
}

/**
 * Removes everything that is only there because of the person (documents, questionnaire, sessions) and clears
 * personal text in the records that stay. Time entries, absences and month figures are kept without a name.
 */
async function purgePerson(c: DbClient, p: Person): Promise<PurgeCounts> {
  const del = deleter(c);
  const { emails, names } = await knownValues(c, p);
  const counts = {
    deletedFiles: (await del(`delete from zt_files where user_id = $1`, [p.id])) + (await del(`delete from zt_documents where user_id = $1`, [p.id])) + (await del(`delete from zt_expenses where user_id = $1 and content is not null`, [p.id])),
    deletedProfiles: await del(`delete from zt_employee_profiles where user_id = $1`, [p.id]),
    deletedOnboardings: await del(`delete from zt_onboarding where user_id = $1`, [p.id]),
    deletedSessions: await del(`delete from zt_sessions where user_id = $1`, [p.id]),
  };
  await c.query(`delete from zt_timers where user_id = $1`, [p.id]);
  await c.query(`delete from zt_pins where user_id = $1`, [p.id]);
  await c.query(`delete from zt_calendar_links where user_id = $1`, [p.id]);
  await c.query(`delete from zt_join_links where user_id = $1`, [p.id]);
  await c.query(`delete from zt_user_qualifications where user_id = $1`, [p.id]);
  await c.query(`delete from zt_youth_records where user_id = $1`, [p.id]);
  await c.query(`delete from zt_sick_claims where user_id = $1`, [p.id]);
  await c.query(`delete from zt_pay_terms where user_id = $1`, [p.id]);
  await c.query(`delete from zt_contract_dates where user_id = $1`, [p.id]);
  await c.query(`delete from zt_vacation_bookings where user_id = $1`, [p.id]);
  await c.query(`delete from zt_corrections where user_id = $1`, [p.id]);
  await c.query(`delete from zt_oncall where user_id = $1`, [p.id]);
  await c.query(`delete from zt_casual_days where user_id = $1`, [p.id]);
  await c.query(`delete from zt_trips where user_id = $1`, [p.id]);
  await c.query(`delete from zt_journeys where user_id = $1`, [p.id]);
  await c.query(`delete from zt_expenses where user_id = $1`, [p.id]);
  await c.query(`delete from zt_availability where user_id = $1`, [p.id]);
  await c.query(`delete from zt_notices n using zt_notice_recipients r where r.notice_id = n.id and r.user_id = $1 and n.vacation_year is not null`, [p.id]);
  await c.query(`delete from zt_notice_recipients where user_id = $1`, [p.id]);
  await c.query(`delete from zt_shift_offers where user_id = $1 or offered->>'userId' = $1::text`, [p.id]);
  await c.query(`delete from zt_shift_handovers where user_id = $1`, [p.id]);
  await c.query(`delete from zt_shift_swaps where $1 in (user_id, other_id)`, [p.id]);
  // an address may meanwhile belong to somebody else
  await c.query(`delete from zt_mail_log m where org_id = $1 and lower(to_email) = any($2::text[]) and not exists (select 1 from zt_users u where u.org_id = $1 and u.email = lower(m.to_email) and u.id <> $3 and u.deleted_at is null)`, [p.org_id, emails, p.id]);
  await c.query(`update zt_time_entries set note = null where user_id = $1 and note is not null`, [p.id]);
  await c.query(`update zt_absences set note = null, decision_note = null where user_id = $1 and (note is not null or decision_note is not null)`, [p.id]);
  await c.query(`update zt_pay_items set label = 'Eintrag' where user_id = $1`, [p.id]);
  // also those about somebody else, or about the month, that name the person
  await c.query(`delete from zt_payroll_questions q where q.user_id = $1 or (q.org_id = $2 and exists (select 1 from unnest($3::text[]) n where position(lower(n) in lower(q.question || ' ' || coalesce(q.answer, ''))) > 0))`, [p.id, p.org_id, names.filter((n) => n.length > 5)]);
  await c.query(`update zt_orders set ordered_by = 'nicht mehr im Betrieb' where org_id = $1 and lower(substring(ordered_by from '[^ ]+$')) = any($2::text[])`, [p.org_id, emails]);
  await c.query(`update zt_account_bookings set reason = '' where user_id = $1`, [p.id]);
  await c.query(`update zt_shifts set note = null, published = published - 'note' where user_id = $1 and (note is not null or published is not null)`, [p.id]);
  await c.query(`update zt_periods set employee_note = null, submitted_ip = null, countersigned_ip = null where user_id = $1`, [p.id]);
  const { rows } = await c.query<{ id: string; snapshot: unknown }>(`select id, snapshot from zt_periods where user_id = $1 and snapshot is not null`, [p.id]);
  for (const r of rows) await c.query(`update zt_periods set snapshot = $2::jsonb where id = $1`, [r.id, JSON.stringify(anonymizeSnapshot(r.snapshot, [...names, ...emails, p.personnel_no ?? '']))]);
  await scrubLog(c, p, { emails, names });
  return counts;
}

/** Completes earlier runs: of people who are already anonymised nothing may be left that purgePerson removes. */
async function cleanAnonymised(db: Db): Promise<number> {
  const has = (table: string, condition = 'true') => `exists (select 1 from ${table} where user_id = u.id and ${condition})`;
  const { rows } = await db.query<Person>(
    `select id, org_id, name, email, personnel_no from zt_users u
      where ${ANONYMOUS} and deleted_at is not null
        and (u.phone is not null
          or ${['zt_files', 'zt_documents', 'zt_employee_profiles', 'zt_onboarding', 'zt_sessions', 'zt_timers'].map((t) => has(t)).join(' or ')}
          or ${['zt_time_entries', 'zt_absences', 'zt_shifts'].map((t) => has(t, 'note is not null')).join(' or ')}
          or ${has('zt_absences', 'decision_note is not null')}
          or ${has('zt_periods', '(employee_note is not null or submitted_ip is not null or countersigned_ip is not null)')}
          or exists (select 1 from zt_audit_log a where a.org_id = u.org_id and (
               (a.entity in ('user','profile') and a.entity_id = u.id::text and (a.before is not null or a.after is not null or (a.action = 'login.failed' and coalesce(a.actor_email, a.ip) is not null)))
            or (a.actor_id = u.id and coalesce(a.actor_email, a.ip) is not null)
            or (a.entity = 'period' and a.before->>'user_id' = u.id::text and a.after->>'reason' is not null))))`,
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
    await lockRetention(c, orgId);
    const { cutoffDate, formerEmployees } = await retentionPreview(c, orgId);
    const del = deleter(c);
    const result: RetentionResult = {
      deletedEntries: 0,
      deletedAbsences: 0,
      deletedAudit: 0,
      deletedFiles: 0,
      deletedProfiles: 0,
      deletedOnboardings: 0,
      deletedSessions: 0,
      anonymized: 0,
      cutoffDate,
    };
    await keepBalances(c, orgId, cutoffDate); // needs contracts and records, so before anything is removed
    // people first: earlier names and addresses are taken from the log
    for (const f of formerEmployees) {
      const { rows } = await c.query<Person>(`select id, org_id, name, email, personnel_no from zt_users where id = $1 for update`, [f.id]);
      const counts = await purgePerson(c, rows[0]);
      for (const k of Object.keys(counts) as Array<keyof PurgeCounts>) result[k] += counts[k];
      await c.query(`update zt_users set name = 'Ehemalige:r Mitarbeiter:in', email = 'geloescht-' || substr(md5(id::text), 1, 12) || '@anonym.invalid', personnel_no = null, phone = null, employment = '{}'::jsonb, manager_id = null, department_id = null, department_since = null, department_history = '[]'::jsonb, invited_at = null, last_login_at = null, consent_at = null, lang = null, updated_at = now(), deleted_at = now() where id = $1`, [f.id]);
      result.anonymized++;
    }
    result.deletedEntries = await del(`delete from zt_time_entries where org_id = $1 and date <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    result.deletedAbsences = await del(`delete from zt_absences where org_id = $1 and date_to <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    result.deletedAudit = await del(`delete from zt_audit_log l where org_id = $1 and at <= ($2::date + interval '1 day') and ${FREE_LOG}`, [orgId, cutoffDate]);
    result.deletedFiles += await del(`delete from zt_documents where org_id = $1 and month <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_periods where org_id = $1 and make_date(year, month, 1) <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_payroll_reports where org_id = $1 and make_date(year, month, 1) <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    for (const table of ['zt_pay_items', 'zt_overtime_decisions', 'zt_account_bookings']) await c.query(`delete from ${table} where org_id = $1 and make_date(year, month, 1) <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_notices n using zt_notice_recipients r where r.notice_id = n.id and n.org_id = $1 and make_date(n.vacation_year, 12, 31) <= $2::date and r.${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_payroll_questions where org_id = $1 and make_date(year, month, 1) <= $2::date and (user_id is null or ${FREE})`, [orgId, cutoffDate]);
    await c.query(`delete from zt_corrections where org_id = $1 and date_to <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_sick_claims where org_id = $1 and date_to <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_pay_terms t where ${OLD_SALARY}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_contract_dates where org_id = $1 and due <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_oncall where org_id = $1 and date <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_casual_days where org_id = $1 and date <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_trips where org_id = $1 and date <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_journeys where org_id = $1 and ${LAST_DAY} <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_expenses where org_id = $1 and date <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_work_slips where org_id = $1 and date <= $2::date and ${FREE}`, [orgId, cutoffDate]);
    await c.query(`delete from zt_shifts where org_id = $1 and date <= $2::date and (user_id is null or ${FREE})`, [orgId, cutoffDate]);
    await audit(c, actor, orgId, 'retention.run', 'org', orgId, null, result);
    return result;
  });
}
