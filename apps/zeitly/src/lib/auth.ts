import 'server-only';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { randomUUID } from 'node:crypto';
import { getDb, type Db } from '@/db/client';
import { env } from './env';
import { ApiError } from './api';
import { forwardedClientIp, ipBucket } from './client-ip';
import { deriveCode, hmac, randomToken, safeEqual, sha256 } from './crypto';
import { clearEvents, countEvent, tooMany, uncountEvent, type Limit } from './rate-limit';
import { escapeHtml, layout, sendMail } from './mail';
import { getOrgById, orgRules, orgTheme, userEmployment, type OrgRow, type UserRow } from './org';
import { audit } from './audit';
import type { Role } from '@/domain/types';

export const SESSION_COOKIE = 'zt_session';

export interface Session {
  user: UserRow;
  org: OrgRow;
  sessionId: string;
}

/** Address of the caller as reported by our own proxy; entries a client sends itself are ignored. */
export function clientIp(): string | null {
  return forwardedClientIp(headers().get('x-forwarded-for'), env.trustedProxies);
}

function tokenHash(token: string): string {
  return hmac(env.sessionSecret || 'dev', token);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

const CODE_ATTEMPTS = 5;
const CODE_REUSE_MINUTES = 30;

/**
 * Login limits. "Here" = this e-mail address from this connection, "mail" = this e-mail address from everywhere.
 * The connection limits are sized for a whole office behind one address. A connection from which the person
 * has signed in lately is not affected by the "mail" limits, so requests from elsewhere cannot keep anyone out.
 */
const LIMITS = {
  codeIp: { max: 200, windowMinutes: 60 },
  codeHere: { max: 5, windowMinutes: 15 },
  codeMail: { max: 20, windowMinutes: 60 },
  verifyIp: { max: 100, windowMinutes: 60 }, // wrong codes only, correct ones are taken back
  verifyHere: { max: 15, windowMinutes: 6 * 60 },
  verifyMail: { max: 60, windowMinutes: 24 * 60 },
} satisfies Record<string, Limit>;

function limitKeys(kind: 'code' | 'verify', email: string, ip: string | null) {
  const mail = hmac(env.sessionSecret || 'dev', `limit:${email}`).slice(0, 32);
  const net = ip ? ipBucket(ip) : null;
  return { ip: net && `${kind}:ip:${net}`, here: net && `${kind}:here:${mail}:${net}`, mail: `${kind}:mail:${mail}` };
}

/** Has this person signed in from this connection in the last 90 days? */
async function knownConnection(db: Db, email: string, ip: string | null): Promise<boolean> {
  if (!ip) return false;
  const { rows } = await db.query<{ ip: string }>(`select distinct a.ip from zt_users u join zt_audit_log a on a.entity = 'user' and a.entity_id = u.id::text and a.action = 'login' where u.email = $1 and a.ip is not null and a.at > now() - interval '90 days'`, [email]);
  return rows.some((r) => ipBucket(r.ip) === ipBucket(ip));
}

/** Counts per e-mail address, here and everywhere; throws 429 when a limit is reached. */
async function countForEmail(db: Db, kind: 'code' | 'verify', email: string, ip: string | null, message: string): Promise<void> {
  const keys = limitKeys(kind, email, ip);
  const here = keys.here ? await countEvent(db, keys.here, kind === 'code' ? LIMITS.codeHere : LIMITS.verifyHere) : 0;
  if (here) throw tooMany(message, here);
  if (await knownConnection(db, email, ip)) return;
  const everywhere = await countEvent(db, keys.mail, kind === 'code' ? LIMITS.codeMail : LIMITS.verifyMail);
  if (everywhere) throw tooMany(message, everywhere);
}

/** The code belongs to a stored random id, so a valid code can be sent again without storing it. */
function loginCode(id: string, email: string): string {
  return deriveCode(env.sessionSecret || 'dev', `login:${id}:${email}`);
}

/** Returns the code to send: the current one while it is still usable (extended), otherwise a new one. */
async function issueCode(db: Db, email: string, ip: string | null): Promise<string> {
  const { rows } = await db.query<{ id: string; code_hash: string }>(
    `update zt_login_codes set expires_at = now() + ($2 || ' minutes')::interval
      where id = (select id from zt_login_codes where email = $1 and consumed_at is null and expires_at > now() order by created_at desc limit 1)
        and consumed_at is null and attempts < $3 and created_at > now() - ($4 || ' minutes')::interval
      returning id, code_hash`,
    [email, String(env.codeTtlMinutes), CODE_ATTEMPTS, String(CODE_REUSE_MINUTES)],
  );
  if (rows[0]) {
    const current = loginCode(rows[0].id, email);
    if (safeEqual(rows[0].code_hash, sha256(`${email}:${current}`))) return current;
  }
  const id = randomUUID();
  const code = loginCode(id, email);
  await db.query(`insert into zt_login_codes (id, email, code_hash, expires_at, ip) values ($1,$2,$3, now() + ($4 || ' minutes')::interval, $5)`, [id, email, sha256(`${email}:${code}`), String(env.codeTtlMinutes), ip]);
  return code;
}

/** Step 1: request a login code. Answers and limits are the same for unknown addresses (no account enumeration). */
export async function requestLoginCode(emailRaw: string, ip: string | null): Promise<{ ok: true; demoCode?: string; accounts: number }> {
  // `next dev` prints mails to the console; everywhere else a missing mail service means nobody could receive the code
  if (!env.demo && !env.resendApiKey && process.env.NODE_ENV !== 'development') throw new ApiError(503, 'Die Anmeldung ist gerade nicht möglich, weil der E-Mail-Versand nicht eingerichtet ist. Bitte die Administration informieren.');
  const email = normalizeEmail(emailRaw);
  const db = await getDb();
  const keys = limitKeys('code', email, ip);
  const byIp = keys.ip ? await countEvent(db, keys.ip, LIMITS.codeIp) : 0;
  if (byIp) throw tooMany('Zu viele Anfragen von diesem Internetanschluss.', byIp);
  await countForEmail(db, 'code', email, ip, 'Zu viele Codes angefordert. Ein bereits gesendeter Code gilt weiter.');
  const code = await issueCode(db, email, ip);
  const { rows: users } = await db.query<UserRow & { org_name: string; theme: OrgRow['theme'] }>(
    `select u.*, o.name as org_name, o.theme from zt_users u join zt_orgs o on o.id = u.org_id where u.email = $1 and u.active and u.deleted_at is null and o.deleted_at is null`,
    [email],
  );
  if (users.length === 0) return { ok: true, accounts: 0 };
  const first = users[0];
  const brand = { name: first.org_name, color: (first.theme as { primary?: string })?.primary };
  const text = `Dein Anmeldecode für ${first.org_name}: ${code}\n\nDer Code ist ${env.codeTtlMinutes} Minuten gültig. Wenn du dich nicht anmelden wolltest, ignoriere diese Nachricht.`;
  const html = layout('Dein Anmeldecode', `<p>Hallo ${escapeHtml(first.name)},</p><p>dein Code für die Zeiterfassung:</p><p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:12px 0">${code}</p><p style="color:#6b7280">Gültig für ${env.codeTtlMinutes} Minuten.</p>`, brand);
  const res = await sendMail({ to: email, subject: `${code} – dein Anmeldecode`, html, text, template: 'login_code', orgId: first.org_id });
  if (!res.ok) console.error('[auth] login code mail failed', res.error);
  return { ok: true, accounts: users.length, demoCode: env.demo ? code : undefined };
}

/** Step 2: verify code and create a session. Returns session token or an error text; throws 429 when a limit is reached. */
export async function verifyLoginCode(emailRaw: string, code: string, ip: string | null, userAgent: string | null, orgSlug?: string | null): Promise<{ token: string; user: UserRow } | { error: string }> {
  const email = normalizeEmail(emailRaw);
  const db = await getDb();
  const keys = limitKeys('verify', email, ip);
  const byIp = keys.ip ? await countEvent(db, keys.ip, LIMITS.verifyIp) : 0;
  if (byIp) throw tooMany('Zu viele falsche Codes von diesem Internetanschluss.', byIp);
  // take one attempt first, compare afterwards: parallel requests share the same five attempts
  const { rows } = await db.query<{ id: string; code_hash: string; attempts: number }>(
    `update zt_login_codes set attempts = attempts + 1
      where id = (select id from zt_login_codes where email = $1 and consumed_at is null and expires_at > now() order by created_at desc limit 1)
        and consumed_at is null and attempts < $2
      returning id, code_hash, attempts`,
    [email, CODE_ATTEMPTS],
  );
  const rec = rows[0];
  if (!rec) {
    const { rows: live } = await db.query(`select 1 from zt_login_codes where email = $1 and consumed_at is null and expires_at > now() limit 1`, [email]);
    return { error: live.length ? 'Zu viele Versuche. Bitte neuen Code anfordern.' : 'Kein gültiger Code. Bitte neuen Code anfordern.' };
  }
  await countForEmail(db, 'verify', email, ip, 'Zu viele falsche Codes für diese E-Mail-Adresse.');
  if (!safeEqual(rec.code_hash, sha256(`${email}:${code.trim()}`))) {
    const { rows: affected } = await db.query<{ id: string; org_id: string }>(`select id, org_id from zt_users where email = $1 and active and deleted_at is null`, [email]);
    for (const u of affected) await audit(db, { id: null, email, ip }, u.org_id, 'login.failed', 'user', u.id, null, { reason: 'wrong_code', attempt: rec.attempts });
    return { error: 'Der Code ist nicht korrekt.' };
  }
  const { rows: consumed } = await db.query(`update zt_login_codes set consumed_at = now() where id = $1 and consumed_at is null returning id`, [rec.id]);
  if (!consumed.length) return { error: 'Dieser Code wurde schon verwendet. Bitte neuen Code anfordern.' };
  await db.query(`update zt_login_codes set consumed_at = now() where email = $1 and consumed_at is null`, [email]); // older codes end with the login
  await uncountEvent(db, [keys.mail, ...(keys.ip ? [keys.ip] : [])]);
  await clearEvents(db, [keys.here, limitKeys('code', email, ip).here].filter((k): k is string => !!k));
  let sql = `select u.* from zt_users u join zt_orgs o on o.id = u.org_id where u.email = $1 and u.active and u.deleted_at is null and o.deleted_at is null`;
  const params: unknown[] = [email];
  if (orgSlug) {
    sql += ` and o.slug = $2`;
    params.push(orgSlug.toLowerCase());
  }
  sql += ` order by u.last_login_at desc nulls last, u.created_at asc limit 1`;
  const { rows: users } = await db.query<UserRow>(sql, params);
  const user = users[0];
  if (!user) return { error: 'Kein aktives Konto für diese E-Mail-Adresse.' };
  const token = randomToken(32);
  await db.query(`insert into zt_sessions (user_id, token_hash, expires_at, user_agent, ip) values ($1,$2, now() + ($3 || ' days')::interval, $4, $5)`, [user.id, tokenHash(token), String(env.sessionDays), userAgent?.slice(0, 300) ?? null, ip]);
  await db.query(`update zt_users set last_login_at = now() where id = $1`, [user.id]);
  await audit(db, { id: user.id, email: user.email, ip }, user.org_id, 'login', 'user', user.id, null, { method: 'email_code' });
  return { token, user };
}

export function sessionCookieOptions(): { name: string; options: { httpOnly: boolean; sameSite: 'lax'; secure: boolean; path: string; maxAge: number } } {
  return {
    name: SESSION_COOKIE,
    options: { httpOnly: true, sameSite: 'lax', secure: env.appUrl.startsWith('https://'), path: '/', maxAge: env.sessionDays * 86400 },
  };
}

export async function getSession(): Promise<Session | null> {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const db = await getDb();
  const { rows } = await db.query<UserRow & { session_id: string; org_deleted: string | null }>(
    `select u.*, s.id as session_id, o.deleted_at as org_deleted from zt_sessions s join zt_users u on u.id = s.user_id join zt_orgs o on o.id = u.org_id
     where s.token_hash = $1 and s.expires_at > now() and u.active and u.deleted_at is null`,
    [tokenHash(token)],
  );
  const row = rows[0];
  if (!row || row.org_deleted) return null;
  const org = await getOrgById(db, row.org_id);
  if (!org) return null;
  // touch session (at most every 10 minutes)
  db.query(`update zt_sessions set last_seen_at = now() where id = $1 and last_seen_at < now() - interval '10 minutes'`, [row.session_id]).catch(() => undefined);
  const { session_id, org_deleted: _o, ...user } = row;
  return { user: user as UserRow, org, sessionId: session_id };
}

export async function destroySession(): Promise<void> {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (!token) return;
  const db = await getDb();
  await db.query(`delete from zt_sessions where token_hash = $1`, [tokenHash(token)]);
}

const ROLE_RANK: Record<Role, number> = { employee: 1, payroll: 2, manager: 3, admin: 4, owner: 5 };

export function hasRole(user: Pick<UserRow, 'role'>, min: Role): boolean {
  return ROLE_RANK[user.role] >= ROLE_RANK[min];
}
export function isManagerOrAbove(user: Pick<UserRow, 'role'>): boolean {
  return hasRole(user, 'manager');
}
export function isAdmin(user: Pick<UserRow, 'role'>): boolean {
  return hasRole(user, 'admin');
}
export function canSeePayroll(user: Pick<UserRow, 'role'>): boolean {
  return user.role === 'payroll' || hasRole(user, 'manager');
}

/** For pages: redirect to login when unauthenticated. */
export async function requireSession(min?: Role): Promise<Session> {
  const s = await getSession();
  if (!s) redirect('/login');
  if (min && !hasRole(s.user, min)) redirect('/app');
  return s;
}

/** For route handlers: returns null → caller responds 401. */
export async function apiSession(min?: Role): Promise<Session | null> {
  const s = await getSession();
  if (!s) return null;
  if (min && !hasRole(s.user, min)) return null;
  return s;
}

export function sessionContext(s: Session) {
  const rules = orgRules(s.org);
  return { rules, theme: orgTheme(s.org), employment: userEmployment(s.user, rules) };
}

export type { Db };
