import 'server-only';
import type { DbClient } from '@/db/client';
import type { DocKind, Profile, ProfileIssue } from '@/domain/onboarding';
import type { EntryLocation } from '@/domain/types';
import { perPerson } from './batch';

export interface FileRow {
  id: string;
  org_id: string;
  user_id: string | null;
  kind: DocKind;
  filename: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  extracted: Record<string, unknown> | null;
  created_at: string;
}
export interface ProfileRow {
  user_id: string;
  org_id: string;
  data: Partial<Profile>;
  consents: Record<string, unknown>;
  completeness: number;
  validation: ProfileIssue[];
  submitted_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  sent_to_payroll_at: string | null;
  updated_at: string;
}
export interface OnboardingRow {
  id: string;
  org_id: string;
  user_id: string;
  status: 'sent' | 'opened' | 'submitted' | 'reviewed' | 'expired' | 'cancelled';
  expires_at: string;
  opened_at: string | null;
  submitted_at: string | null;
  created_at: string;
}
/** What employees were told about a shift. */
export interface ShiftVersion {
  userId: string;
  date: string;
  start: string;
  end: string;
  breakMinutes: number;
  location: EntryLocation;
  projectId: string | null;
  note: string | null;
}
export interface ShiftRow {
  id: string;
  org_id: string;
  user_id: string;
  date: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  location: EntryLocation;
  project_id: string | null;
  note: string | null;
  status: 'draft' | 'published';
  adopted_entry_id: string | null;
  /** Of a draft that was published before: the version that still counts for the employee. */
  published: ShiftVersion | null;
  /** Taken out by the manager; ends with the next publication. */
  removed: boolean;
  /** Ids of the qualifications whoever works it must have; for those who plan, not part of what employees see. */
  needs: string[];
  /** Of an open shift: who is needed. Of one with a person: the department they work for, when it is not their own. */
  department_id?: string | null;
  /** Only from listPublishedShifts: the manager has changed or taken out this shift since. */
  pending?: boolean;
}
export interface ShiftTemplateRow {
  id: string;
  org_id: string;
  name: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  location: EntryLocation;
  project_id: string | null;
  color: string | null;
  needs: string[];
  /** second part on the same day */
  second_start: string | null;
  second_end: string | null;
  second_break_minutes: number;
  /** null, from before it had a place of its own: as in the first part */
  second_location: EntryLocation | null;
  second_project_id: string | null;
}
export interface ApiKeyRow {
  id: string;
  org_id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

// ---- files
export async function listFiles(db: DbClient, orgId: string, userId: string): Promise<FileRow[]> {
  const { rows } = await db.query<FileRow>(`select id, org_id, user_id, kind, filename, mime, size_bytes, sha256, extracted, created_at from zt_files where org_id = $1 and user_id = $2 and deleted_at is null order by created_at`, [orgId, userId]);
  return rows;
}
export async function getFileWithContent(db: DbClient, orgId: string, id: string): Promise<(FileRow & { content: Uint8Array }) | null> {
  const { rows } = await db.query<FileRow & { content: Uint8Array | string }>(`select id, org_id, user_id, kind, filename, mime, size_bytes, sha256, extracted, created_at, content from zt_files where org_id = $1 and id = $2 and deleted_at is null`, [orgId, id]);
  const r = rows[0];
  if (!r) return null;
  const content = typeof r.content === 'string' ? Buffer.from(r.content.replace(/^\\x/, ''), 'hex') : r.content;
  return { ...r, content: new Uint8Array(content) };
}
export async function insertFile(db: DbClient, f: { orgId: string; userId: string | null; kind: DocKind; filename: string; mime: string; content: Uint8Array; sha256: string; extracted?: unknown; via: string }): Promise<FileRow> {
  const { rows } = await db.query<FileRow>(
    `insert into zt_files (org_id, user_id, kind, filename, mime, size_bytes, sha256, content, extracted, uploaded_via) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id, org_id, user_id, kind, filename, mime, size_bytes, sha256, extracted, created_at`,
    [f.orgId, f.userId, f.kind, f.filename, f.mime, f.content.length, f.sha256, Buffer.from(f.content), f.extracted == null ? null : JSON.stringify(f.extracted), f.via],
  );
  return rows[0];
}
export async function deleteFile(db: DbClient, orgId: string, id: string): Promise<void> {
  await db.query(`delete from zt_files where org_id = $1 and id = $2`, [orgId, id]);
}

// ---- profiles
export async function getProfile(db: DbClient, orgId: string, userId: string): Promise<ProfileRow | null> {
  const { rows } = await db.query<ProfileRow>(`select * from zt_employee_profiles where org_id = $1 and user_id = $2`, [orgId, userId]);
  return rows[0] ?? null;
}
export async function upsertProfile(db: DbClient, orgId: string, userId: string, patch: { data?: unknown; consents?: unknown; completeness?: number; validation?: unknown; submitted?: boolean }): Promise<ProfileRow> {
  const { rows } = await db.query<ProfileRow>(
    `insert into zt_employee_profiles (user_id, org_id, data, consents, completeness, validation, submitted_at)
     values ($2, $1, coalesce($3::jsonb, '{}'::jsonb), coalesce($4::jsonb, '{}'::jsonb), coalesce($5, 0), coalesce($6::jsonb, '[]'::jsonb), case when $7 then now() else null end)
     on conflict (user_id) do update set
       data = coalesce($3::jsonb, zt_employee_profiles.data),
       consents = coalesce($4::jsonb, zt_employee_profiles.consents),
       completeness = coalesce($5, zt_employee_profiles.completeness),
       validation = coalesce($6::jsonb, zt_employee_profiles.validation),
       submitted_at = case when $7 then now() else zt_employee_profiles.submitted_at end,
       reviewed_by = case when $7 then null else zt_employee_profiles.reviewed_by end, -- a new submission needs a new review
       reviewed_at = case when $7 then null else zt_employee_profiles.reviewed_at end,
       sent_to_payroll_at = case when $7 then null else zt_employee_profiles.sent_to_payroll_at end,
       updated_at = now()
     returning *`,
    [orgId, userId, patch.data == null ? null : JSON.stringify(patch.data), patch.consents == null ? null : JSON.stringify(patch.consents), patch.completeness ?? null, patch.validation == null ? null : JSON.stringify(patch.validation), !!patch.submitted],
  );
  return rows[0];
}

/** The data are no longer the ones that were submitted or reviewed. */
export async function markProfileChanged(db: DbClient, orgId: string, userId: string): Promise<void> {
  await db.query(`update zt_employee_profiles set submitted_at = null, reviewed_by = null, reviewed_at = null, sent_to_payroll_at = null, updated_at = now() where org_id = $1 and user_id = $2 and (submitted_at is not null or reviewed_at is not null)`, [orgId, userId]);
}

// ---- onboarding tokens
/** Serialises everything that creates, ends or uses the links of one person. Always taken before the link row. */
export async function lockPerson(c: DbClient, userId: string): Promise<{ active: boolean } | null> {
  return (await c.query<{ active: boolean }>(`select active from zt_users where id = $1 and deleted_at is null for update`, [userId])).rows[0] ?? null;
}
/** Inside a transaction, after lockPerson: the new link replaces all earlier ones. */
export async function createOnboarding(c: DbClient, orgId: string, userId: string, tokenHash: string, createdBy: string | null, days = 14): Promise<OnboardingRow> {
  await c.query(`update zt_onboarding set status = 'cancelled' where org_id = $1 and user_id = $2 and status <> 'cancelled'`, [orgId, userId]);
  const { rows } = await c.query<OnboardingRow>(`insert into zt_onboarding (org_id, user_id, token_hash, expires_at, created_by, created_at) values ($1,$2,$3, now() + ($4 || ' days')::interval, $5, clock_timestamp()) returning id, org_id, user_id, status, expires_at, opened_at, submitted_at, created_at`, [orgId, userId, tokenHash, String(days), createdBy]);
  return rows[0];
}
export async function hasSubmitted(db: DbClient, orgId: string, userId: string): Promise<boolean> {
  return (await db.query(`select 1 from zt_onboarding where org_id = $1 and user_id = $2 and submitted_at is not null limit 1`, [orgId, userId])).rows.length > 0;
}
/** Ends links that are not submitted yet; returns how many there were. */
export async function cancelOnboarding(db: DbClient, orgId: string, userId: string): Promise<number> {
  const { rows } = await db.query(`update zt_onboarding set status = 'cancelled' where org_id = $1 and user_id = $2 and status in ('sent','opened') returning id`, [orgId, userId]);
  return rows.length;
}
export async function getOnboardingByHash(db: DbClient, tokenHash: string): Promise<OnboardingRow | null> {
  const { rows } = await db.query<OnboardingRow>(`select id, org_id, user_id, status, expires_at, opened_at, submitted_at, created_at from zt_onboarding where token_hash = $1`, [tokenHash]);
  return rows[0] ?? null;
}
export async function latestOnboarding(db: DbClient, orgId: string, userId: string): Promise<OnboardingRow | null> {
  const { rows } = await db.query<OnboardingRow>(`select id, org_id, user_id, status, expires_at, opened_at, submitted_at, created_at from zt_onboarding where org_id = $1 and user_id = $2 order by created_at desc limit 1`, [orgId, userId]);
  return rows[0] ?? null;
}
export async function setOnboardingStatus(db: DbClient, id: string, status: OnboardingRow['status']): Promise<void> {
  await db.query(`update zt_onboarding set status = $2, opened_at = case when $2 = 'opened' and opened_at is null then now() else opened_at end, submitted_at = case when $2 = 'submitted' then now() else submitted_at end where id = $1 and case $2 when 'opened' then status = 'sent' when 'expired' then status in ('sent','opened') else true end`, [id, status]);
}
export async function onboardingOverview(db: DbClient, orgId: string): Promise<Array<{ user_id: string; status: string | null; completeness: number | null; submitted_at: string | null; reviewed_at: string | null; sent_to_payroll_at: string | null; expires_at: string | null; submitted_before: boolean }>> {
  const { rows } = await db.query<{ user_id: string; status: string | null; completeness: number | null; submitted_at: string | null; reviewed_at: string | null; sent_to_payroll_at: string | null; expires_at: string | null; submitted_before: boolean }>(
    `select u.id as user_id, o.status, p.completeness, p.submitted_at, p.reviewed_at, p.sent_to_payroll_at, o.expires_at,
            exists (select 1 from zt_onboarding where user_id = u.id and submitted_at is not null) as submitted_before
       from zt_users u
       left join lateral (select status, expires_at from zt_onboarding where user_id = u.id order by created_at desc limit 1) o on true
       left join zt_employee_profiles p on p.user_id = u.id
      where u.org_id = $1 and u.deleted_at is null`,
    [orgId],
  );
  return rows;
}

// ---- shifts
const SHIFT_COLS = 'id, org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, note, status, adopted_entry_id, published, removed, needs, department_id';
/** The plan as the managers have it now, drafts included; shifts without a person are in open-shifts.ts. For everything that counts for employees use listPublishedShifts. */
export async function listShifts(db: DbClient, orgId: string, from: string, to: string, users?: string | string[]): Promise<ShiftRow[]> {
  const params: unknown[] = [orgId, from, to];
  if (users) params.push([users].flat());
  const { rows } = await db.query<ShiftRow>(`select ${SHIFT_COLS} from zt_shifts where org_id = $1 and deleted_at is null and not removed and date between $2 and $3 and ${users ? 'user_id = any($4::uuid[])' : 'user_id is not null'} order by date, start_time`, params);
  return rows;
}
/** The plan employees know: the version last published, whatever was changed since. */
export function listPublishedShifts(db: DbClient, orgId: string, from: string, to: string, users?: string | string[]): Promise<ShiftRow[]> {
  return typeof users === 'string' ? publishedOf(db, users, orgId, from, to) : publishedShifts(db, orgId, from, to, users);
}
const publishedOf = perPerson((db, ids: string[], orgId: string, from: string, to: string) => publishedShifts(db, orgId, from, to, ids), (r: ShiftRow) => r.user_id);
async function publishedShifts(db: DbClient, orgId: string, from: string, to: string, users?: string[]): Promise<ShiftRow[]> {
  const params: unknown[] = [orgId, from, to];
  if (users) params.push(users);
  // `not removed`: during a rolling update an instance of the previous version may publish a shift that was taken out
  const { rows } = await db.query<ShiftRow>(
    `select ${SHIFT_COLS} from zt_shifts where org_id = $1 and deleted_at is null
     and ((status = 'published' and not removed and date between $2::date and $3::date) or (status = 'draft' and published->>'date' between $2::text and $3::text))
     ${users ? `and (user_id = any($4::uuid[]) or published->>'userId' = any($4::text[]))` : ''}`,
    params,
  );
  return rows
    .map((r): ShiftRow => {
      const p = r.status === 'draft' ? r.published : null;
      return p ? { ...r, user_id: p.userId, date: p.date, start_time: p.start, end_time: p.end, break_minutes: p.breakMinutes, location: p.location, project_id: p.projectId, note: p.note, status: 'published', pending: true } : r;
    })
    .filter((r) => !users || users.includes(r.user_id))
    .sort((a, b) => (a.date + a.start_time < b.date + b.start_time ? -1 : 1));
}
/** Changes in the plan of these days that employees do not know yet, also shifts that leave them. */
export async function listPendingShifts(db: DbClient, orgId: string, from: string, to: string): Promise<ShiftRow[]> {
  const { rows } = await db.query<ShiftRow>(`select ${SHIFT_COLS} from zt_shifts where org_id = $1 and deleted_at is null and user_id is not null and status = 'draft' and (date between $2::date and $3::date or published->>'date' between $2::text and $3::text) order by date, start_time`, [orgId, from, to]);
  return rows;
}
export const shiftVersion = (r: ShiftRow): ShiftVersion => ({ userId: r.user_id, date: r.date, start: r.start_time, end: r.end_time, breakMinutes: r.break_minutes, location: r.location, projectId: r.project_id, note: r.note });
export async function listTemplates(db: DbClient, orgId: string): Promise<ShiftTemplateRow[]> {
  const { rows } = await db.query<ShiftTemplateRow>(`select * from zt_shift_templates where org_id = $1 order by start_time`, [orgId]);
  return rows;
}

// ---- api keys
export async function listApiKeys(db: DbClient, orgId: string): Promise<ApiKeyRow[]> {
  const { rows } = await db.query<ApiKeyRow>(`select id, org_id, name, key_prefix, scopes, created_at, last_used_at, revoked_at from zt_api_keys where org_id = $1 order by created_at desc`, [orgId]);
  return rows;
}
export async function findApiKey(db: DbClient, keyHash: string): Promise<(ApiKeyRow & { time_zone: string }) | null> {
  const { rows } = await db.query<ApiKeyRow & { time_zone: string }>(`select k.id, k.org_id, k.name, k.key_prefix, k.scopes, k.created_at, k.last_used_at, k.revoked_at, o.time_zone from zt_api_keys k join zt_orgs o on o.id = k.org_id where k.key_hash = $1 and k.revoked_at is null and o.deleted_at is null`, [keyHash]);
  const r = rows[0];
  if (r) db.query(`update zt_api_keys set last_used_at = now() where id = $1`, [r.id]).catch(() => undefined);
  return r ?? null;
}

/**
 * What is stored with a shift that somebody else gets: it stays work for the department it was planned for. Empty as long
 * as that is the one of its person anyway; what is stored with a person already stays, since others may still know it so.
 */
export async function departmentKept(c: DbClient, orgId: string, sh: { user_id: string | null; department_id?: string | null }, to: string): Promise<string | null> {
  if (sh.user_id === to || (sh.user_id && sh.department_id)) return sh.department_id ?? null;
  const { rows } = await c.query<{ id: string; department_id: string | null }>(`select u.id, d.id as department_id from zt_users u left join zt_departments d on d.id = u.department_id where u.org_id = $1 and u.id = any($2::uuid[])`, [orgId, [sh.user_id || null, to]]);
  const of = (id: string | null) => rows.find((r) => r.id === id)?.department_id ?? null;
  const from = sh.department_id ?? of(sh.user_id);
  return from === of(to) ? null : from;
}
