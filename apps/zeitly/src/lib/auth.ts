import 'server-only';
import type { Lang } from '@/i18n/core';
import { loadT } from '@/i18n/load';
import { langOf } from '@/i18n/server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { randomUUID } from 'node:crypto';
import { contractOn } from '@/domain/contract';
import { toISODate } from '@/domain/time';
import { getDb, type Db, type DbClient } from '@/db/client';
import { env } from './env';
import { ApiError, isWrite } from './api';
import { forwardedClientIp, ipBucket, isCloudflare, noteClientIp } from './client-ip';
import { knownDevice } from './device';
import { deriveCode, hmac, randomToken, safeEqual, sha256 } from './crypto';
import { clearEvents, countEvent, limitReached, tooMany, uncountEvent, waitText, type Limit } from './rate-limit';
import { escapeHtml, layout, sendMail } from './mail';
import { getOrgById, orgRules, orgTheme, userEmployment, type OrgRow, type UserRow } from './org';
import { audit } from './audit';
import { join, JOIN_GONE, joining, limitJoinCodes } from './join';
import { trialOf, trialOver } from './trial';
import type { Role } from '@/domain/types';

export const SESSION_COOKIE = 'zt_session';

export interface Session {
  user: UserRow;
  org: OrgRow;
  sessionId: string;
  /** The mailbox confirmed with the login code; null for sessions from before this was kept. */
  confirmedEmail?: string | null;
}

/** Address of the caller as reported by our own proxy; entries a client sends itself are ignored. */
export function clientIp(): string | null {
  const ip = forwardedClientIp(headers().get('x-forwarded-for'), env.trustedProxies);
  noteClientIp(ip);
  return ip;
}

function tokenHash(token: string): string {
  return hmac(env.sessionSecret || 'dev', token);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

const CODE_REUSE_MINUTES = 30;
const SHORT = 6;
const LONG = 10;

/**
 * Login limits. A six-digit code could be found by trying, so wrong entries are limited. Limits that others can
 * use up must not keep the person out: once one is reached, the next code has ten digits. That cannot be found by
 * trying and is therefore not subject to any limit. The connection limits are sized for an office behind one address.
 */
const LIMITS = {
  codeIp: { max: 200, windowMinutes: 60 },
  codeHere: { max: 5, windowMinutes: 15 },
  codeTotal: { max: 20, windowMinutes: 60 }, // over this, a code is mailed at most every `codeSent` minutes
  codeSent: { max: 1, windowMinutes: 5 },
  tries: { max: 5, windowMinutes: 10 }, // starts again with the next code request
  verifyIp: { max: 100, windowMinutes: 60 },
  verifyHere: { max: 15, windowMinutes: 6 * 60 },
  verifyTotal: { max: 60, windowMinutes: 24 * 60 },
} satisfies Record<string, Limit>;

/**
 * Counters that apply to this caller. "Here" = this e-mail address from this connection, "total" = from everywhere.
 * On a device on which the person has signed in, "total" counts for that device only and the connection limit does
 * not apply; on a connection from which the person has signed in lately there is no "total". An address that many
 * unrelated people share (Cloudflare) is not a connection.
 */
async function limitKeys(db: Db, email: string, ip: string | null, deviceCookie: string | null) {
  const mail = hmac(env.sessionSecret || 'dev', `limit:${email}`).slice(0, 32);
  const net = ip && !isCloudflare(ip) ? ipBucket(ip) : null;
  const device = knownDevice(deviceCookie, email);
  const from = net ?? device;
  const total = device ? `dev:${mail}:${device}` : net && (await signedInFrom(db, email, net)) ? null : `mail:${mail}`;
  const keys = (kind: 'code' | 'verify') => ({ ip: net && !device ? `${kind}:ip:${net}` : null, here: from && `${kind}:here:${mail}:${from}`, total: total && `${kind}:${total}` });
  return { code: keys('code'), verify: keys('verify'), tries: from && `tries:${mail}:${from}`, sent: `sent:${mail}` };
}
type Keys = Awaited<ReturnType<typeof limitKeys>>;

/** Has this person signed in from this connection in the last 90 days? */
async function signedInFrom(db: Db, email: string, net: string): Promise<boolean> {
  const { rows } = await db.query<{ ip: string }>(`select distinct a.ip from zt_users u join zt_audit_log a on a.entity = 'user' and a.entity_id = u.id::text and a.action = 'login' where u.email = $1 and a.ip is not null and a.at > now() - interval '90 days'`, [email]);
  return rows.some((r) => ipBucket(r.ip) === net);
}

/** Ten digits as soon as six could not be entered here. */
async function codeDigits(db: Db, keys: Keys): Promise<number> {
  const checks = [[keys.verify.ip, LIMITS.verifyIp], [keys.verify.here, LIMITS.verifyHere], [keys.verify.total, LIMITS.verifyTotal]] as const;
  for (const [key, limit] of checks) if (key && (await limitReached(db, key, limit))) return LONG;
  return SHORT;
}

/** The code belongs to a stored random id, so a valid code can be sent again without storing it. */
function loginCode(id: string, email: string, digits: number): string {
  return deriveCode(env.sessionSecret || 'dev', `login:${id}:${email}`, digits);
}
const codeHash = (email: string, code: string) => sha256(`${email}:${code}`);

interface LiveCode {
  id: string;
  code_hash: string;
  reusable: boolean;
}
/** Codes that can be entered now, newest first. A newer code does not end an older one that is still valid. */
async function liveCodes(db: DbClient, email: string): Promise<LiveCode[]> {
  return (await db.query<LiveCode>(`select id, code_hash, created_at > now() - ($2 || ' minutes')::interval as reusable from zt_login_codes where email = $1 and consumed_at is null and expires_at > now() order by created_at desc`, [email, String(CODE_REUSE_MINUTES)])).rows;
}
const hasDigits = (c: LiveCode, email: string, digits: number) => safeEqual(c.code_hash, codeHash(email, loginCode(c.id, email, digits)));

/** Returns the code to send: the current one while it is still usable (extended), otherwise a new one. Parallel requests get the same code. */
async function issueCode(db: Db, email: string, ip: string | null, digits: number): Promise<{ code: string; fresh: boolean }> {
  return db.tx(async (c) => {
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`zt_login:${email}`]);
    const current = (await liveCodes(c, email)).find((l) => l.reusable && hasDigits(l, email, digits));
    if (current) {
      const { rows } = await c.query(`update zt_login_codes set expires_at = now() + ($2 || ' minutes')::interval where id = $1 and consumed_at is null returning id`, [current.id, String(env.codeTtlMinutes)]);
      if (rows.length) return { code: loginCode(current.id, email, digits), fresh: false };
    }
    const id = randomUUID();
    const code = loginCode(id, email, digits);
    await c.query(`insert into zt_login_codes (id, email, code_hash, expires_at, ip) values ($1,$2,$3, now() + ($4 || ' minutes')::interval, $5)`, [id, email, codeHash(email, code), String(env.codeTtlMinutes), ip]);
    return { code, fresh: true };
  });
}

/** Is there a code from an earlier mail that would still be accepted here? */
async function earlierCodeWorks(db: Db, email: string, keys: Keys): Promise<boolean> {
  const live = await liveCodes(db, email);
  if (live.some((l) => hasDigits(l, email, LONG))) return true;
  if (!live.length || (await codeDigits(db, keys)) === LONG) return false;
  return !(keys.tries && (await limitReached(db, keys.tries, LIMITS.tries)));
}

export interface CodeRequested {
  ok: true;
  accounts: number;
  demoCode?: string;
  /** Set when the code is longer than usual. */
  digits?: number;
  /** No further mail: the code sent a few minutes ago goes on working. */
  repeated?: true;
}

/** Step 1: request a login code. Answers and limits are the same for unknown addresses (no account enumeration). */
export async function requestLoginCode(emailRaw: string, ip: string | null, deviceCookie: string | null = null, lang?: Lang, joinToken?: string): Promise<CodeRequested> {
  // `next dev` prints mails to the console; everywhere else a missing mail service means nobody could receive the code
  if (!env.demo && !env.resendApiKey && process.env.NODE_ENV !== 'development') throw new ApiError(503, 'Die Anmeldung ist gerade nicht möglich, weil der E-Mail-Versand nicht eingerichtet ist. Bitte die Administration informieren.');
  const email = normalizeEmail(emailRaw);
  const db = await getDb();
  const keys = await limitKeys(db, email, ip, deviceCookie);
  const byIp = keys.code.ip ? await countEvent(db, keys.code.ip, LIMITS.codeIp) : 0;
  if (byIp) throw tooMany('Zu viele Anfragen von diesem Internetanschluss.', byIp);
  const here = keys.code.here ? await countEvent(db, keys.code.here, LIMITS.codeHere) : 0;
  if (here) throw tooMany(`Zu viele Codes angefordert.${(await earlierCodeWorks(db, email, keys)) ? ' Ein bereits gesendeter Code gilt weiter.' : ''}`, here);
  const crowded = keys.code.total ? (await countEvent(db, keys.code.total, LIMITS.codeTotal)) > 0 : false;

  const invited = joinToken ? await joining(db, joinToken) : null;
  if (joinToken && !invited) throw new ApiError(410, JOIN_GONE);
  if (invited) await limitJoinCodes(db, invited);

  const digits = await codeDigits(db, keys);
  const { code, fresh } = await issueCode(db, email, ip, digits);
  if (keys.tries) await clearEvents(db, [keys.tries]);
  const sentKey = `${keys.sent}:${digits}`;
  const justSent = (await countEvent(db, sentKey, LIMITS.codeSent)) > 0;
  const result: CodeRequested = { ok: true, accounts: 0, digits: digits === SHORT ? undefined : digits };
  if (crowded && justSent && !fresh) return { ...result, repeated: true, demoCode: env.demo ? code : undefined };

  const { rows: users } = await db.query<UserRow & { org_name: string; theme: OrgRow['theme']; trial: boolean }>(
    `select u.*, o.name as org_name, o.theme, o.trial_ends_at is not null as trial from zt_users u join zt_orgs o on o.id = u.org_id where u.email = $1 and u.active and u.deleted_at is null and o.deleted_at is null order by u.last_login_at desc nulls last, u.created_at asc`,
    [email],
  );
  if (users.length === 0 && !invited) return result;
  // The name of a company on trial appears only to people who have signed in there before: anybody can register one.
  const known = invited ? undefined : users.find((u) => u.last_login_at || !u.trial);
  const orgId = (invited ?? known ?? users[0])!.org_id;
  const place = known ? known.org_name : 'Fairhours';
  const brand = { name: place, color: known && (known.theme as { primary?: string })?.primary };
  // what was chosen on the login page just now counts, then the setting of the person, then the browser
  const t = await loadT(lang ?? langOf(invited?.lang ? invited : users.find((u) => u.lang)));
  const minutes = { n: env.codeTtlMinutes };
  const why = digits === SHORT ? '' : t('Der Code ist diesmal zehnstellig, weil vorher mehrere falsche Codes eingegeben wurden. Dein Konto bleibt damit geschützt.');
  const text = `${t('Dein Anmeldecode für {firm}: {code}', { firm: place, code })}\n\n${t('Der Code ist {n} Minuten gültig. Wenn du dich nicht anmelden wolltest, ignoriere diese Nachricht.', minutes)}${why && `\n\n${why}`}`;
  const html = layout(t('Dein Anmeldecode'), `<p>${t('Hallo')}${known ? ` ${escapeHtml(known.name)}` : ''},</p><p>${t('dein Code für die Zeiterfassung:')}</p><p style="font-size:32px;letter-spacing:${digits === SHORT ? 6 : 3}px;font-weight:700;margin:12px 0">${code}</p><p style="color:#6b7280">${t('Gültig für {n} Minuten.', minutes)}${why && ` ${why}`}</p>`, brand, t);
  const res = await sendMail({ to: email, subject: t('{code} – dein Anmeldecode', { code }), html, text, template: 'login_code', orgId });
  if (!res.ok) {
    console.error('[auth] login code mail failed', res.error);
    await clearEvents(db, [sentKey]); // the next request sends it again
  }
  return { ...result, accounts: users.length, demoCode: env.demo ? code : undefined };
}

export interface OrgChoice {
  slug: string;
  name: string;
  /** never signed in there before */
  isNew: boolean;
  /** the account there is in use and sees the payroll data */
  payroll: boolean;
}

/** Step 2: verify code and create a session. Returns session token, an error text or the companies to choose from; throws 429 when a limit is reached. */
export async function verifyLoginCode(emailRaw: string, codeRaw: string, ip: string | null, userAgent: string | null, orgSlug?: string | null, deviceCookie: string | null = null, joinToken?: string): Promise<{ token: string; user: UserRow } | { error: string } | { choose: OrgChoice[] }> {
  const email = normalizeEmail(emailRaw);
  const code = codeRaw.trim();
  const long = code.length === LONG;
  const db = await getDb();
  const keys = await limitKeys(db, email, ip, deviceCookie);
  const counted: string[] = [];
  let limited = false;
  /** Counts the entry before it is compared, so parallel entries share the limit. Refuses six-digit codes over it. */
  const count = async (key: string | null, limit: Limit, where: string) => {
    if (!key) return;
    const wait = await countEvent(db, key, limit);
    counted.push(key);
    if (!wait) return;
    limited = true;
    if (!long) throw new ApiError(429, `Zu viele falsche Codes ${where}. Bitte neuen Code anfordern, er ist dann zehnstellig. Sechsstellige Codes gehen wieder ${waitText(wait)}.`, { retryAfterSeconds: wait });
  };
  await count(keys.verify.ip, LIMITS.verifyIp, 'von diesem Internetanschluss');
  const live = await liveCodes(db, email);
  if (!live.length) return { error: 'Kein gültiger Code. Bitte neuen Code anfordern.' };
  if (!long && keys.tries && (await countEvent(db, keys.tries, LIMITS.tries))) return { error: 'Zu viele Versuche. Bitte neuen Code anfordern.' };
  await count(keys.verify.here, LIMITS.verifyHere, 'für diese E-Mail-Adresse');
  await count(keys.verify.total, LIMITS.verifyTotal, 'für diese E-Mail-Adresse');

  const rec = live.find((l) => safeEqual(l.code_hash, codeHash(email, code)));
  if (!rec) {
    if (!limited) {
      const { rows: affected } = await db.query<{ id: string; org_id: string }>(`select u.id, u.org_id from zt_users u join zt_orgs o on o.id = u.org_id where u.email = $1 and u.active and u.deleted_at is null and (u.last_login_at is not null or o.trial_ends_at is null)`, [email]);
      for (const u of affected) await audit(db, { id: null, email, ip }, u.org_id, 'login.failed', 'user', u.id, null, { reason: 'wrong_code' });
    }
    return { error: 'Der Code ist nicht korrekt.' };
  }
  const settled = async () => {
    await uncountEvent(db, counted);
    await clearEvents(db, [keys.verify.here, keys.code.here, keys.tries].filter((k): k is string => !!k));
  };
  if (joinToken) {
    const user = await db.tx(async (c) => {
      const { rows: mine } = await c.query(`update zt_login_codes set consumed_at = now() where id = $1 and consumed_at is null returning id`, [rec.id]);
      if (!mine.length) return null;
      const joined = await join(c, joinToken, email, ip);
      await c.query(`update zt_login_codes set consumed_at = now() where email = $1 and consumed_at is null`, [email]); // older codes end with the login
      return joined;
    }).catch(async (e) => {
      // the code was right, it is the address or the link that does not fit
      if (e instanceof ApiError) await uncountEvent(db, [...counted, ...(!long && keys.tries ? [keys.tries] : [])]);
      throw e;
    });
    if (!user) return { error: 'Dieser Code wurde schon verwendet. Bitte neuen Code anfordern.' };
    await settled();
    return { token: await openSession(db, user, ip, userAgent, 'join'), user };
  }
  const { rows: users } = await db.query<UserRow & { org_name: string; slug: string }>(`select u.*, o.name as org_name, o.slug from zt_users u join zt_orgs o on o.id = u.org_id where u.email = $1 and u.active and u.deleted_at is null and o.deleted_at is null order by u.last_login_at desc nulls last, u.created_at asc`, [email]);
  if (!users.length) return { error: 'Kein aktives Konto für diese E-Mail-Adresse.' };
  const picked = users.length === 1 ? users[0] : users.find((u) => u.slug === orgSlug?.toLowerCase());
  if (!picked) {
    // the code stays valid and goes with the choice; this entry was right, so it does not count
    await uncountEvent(db, [...counted, ...(!long && keys.tries ? [keys.tries] : [])]);
    return { choose: users.map((u) => ({ slug: u.slug, name: u.org_name, isNew: !u.last_login_at, payroll: !!u.last_login_at && canSeePayroll(u) })) };
  }
  const { rows: consumed } = await db.query(`update zt_login_codes set consumed_at = now() where id = $1 and consumed_at is null returning id`, [rec.id]);
  if (!consumed.length) return { error: 'Dieser Code wurde schon verwendet. Bitte neuen Code anfordern.' };
  await db.query(`update zt_login_codes set consumed_at = now() where email = $1 and consumed_at is null`, [email]); // older codes end with the login
  await settled();
  const { org_name: _name, slug: _slug, ...user } = picked;
  return { token: await openSession(db, user, ip, userAgent, 'email_code'), user };
}

/** Signs the person in; the token goes into the session cookie. */
export async function openSession(db: DbClient, user: UserRow, ip: string | null, userAgent: string | null, method: string, expiresAt: string | null = null): Promise<string> {
  const token = randomToken(32);
  await db.query(`insert into zt_sessions (user_id, token_hash, expires_at, user_agent, ip, email) values ($1,$2, coalesce($6::timestamptz, now() + ($3 || ' days')::interval), $4, $5, $7)`, [user.id, tokenHash(token), String(env.sessionDays), userAgent?.slice(0, 300) ?? null, ip, expiresAt, user.email]);
  await db.query(`update zt_users set last_login_at = now() where id = $1`, [user.id]);
  await audit(db, { id: user.id, email: user.email, ip }, user.org_id, 'login', 'user', user.id, null, { method });
  return token;
}

/**
 * Another account of the same person takes the place of this one: the old session ends, and the new one lasts no longer
 * than the old one would have, so a login code is needed as often as before. Null when the session has ended meanwhile.
 */
export async function switchSession(db: Db, s: Session, to: UserRow, ip: string | null, userAgent: string | null): Promise<string | null> {
  return db.tx(async (c) => {
    const { rows } = await c.query<{ expires_at: string }>(`delete from zt_sessions where id = $1 and expires_at > now() returning expires_at`, [s.sessionId]);
    return rows.length ? openSession(c, to, ip, userAgent, 'switch', rows[0].expires_at) : null;
  });
}

/** First page after signing in. */
export function homeOf(user: Pick<UserRow, 'role'>): string {
  return user.role === 'payroll' ? '/admin/export' : hasRole(user, 'admin') ? '/admin' : '/app';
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
  const { rows } = await db.query<UserRow & { session_id: string; session_email: string | null; org_deleted: string | null }>(
    `select u.*, s.id as session_id, s.email as session_email, o.deleted_at as org_deleted from zt_sessions s join zt_users u on u.id = s.user_id join zt_orgs o on o.id = u.org_id
     where s.token_hash = $1 and s.expires_at > now() and u.active and u.deleted_at is null`,
    [tokenHash(token)],
  );
  const row = rows[0];
  if (!row || row.org_deleted) return null;
  const org = await getOrgById(db, row.org_id);
  if (!org) return null;
  // touch session (at most every 10 minutes)
  db.query(`update zt_sessions set last_seen_at = now() where id = $1 and last_seen_at < now() - interval '10 minutes'`, [row.session_id]).catch(() => undefined);
  const { session_id, session_email, org_deleted: _o, ...user } = row;
  return { user: user as UserRow, org, sessionId: session_id, confirmedEmail: session_email };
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

/** Signed out, a link from a mail still leads to its page after the login. */
function toLogin(): never {
  const page = `${headers().get('x-pathname') ?? ''}${headers().get('x-search') ?? ''}`;
  redirect(page && page !== '/app' ? `/login?next=${encodeURIComponent(page)}` : '/login');
}

/** For pages: redirect to login when unauthenticated. */
export async function requireSession(min?: Role): Promise<Session> {
  const s = await getSession();
  if (!s) toLogin();
  if (min && !hasRole(s.user, min)) redirect('/app');
  return s;
}

/** For route handlers: returns null → caller responds 401. After the trial only reading goes on, except where `afterTrial` says otherwise. */
export async function apiSession(min?: Role, opts: { afterTrial?: 'open' } = {}): Promise<Session | null> {
  const s = await getSession();
  if (!s) return null;
  if (min && !hasRole(s.user, min)) return null;
  if (isWrite() && opts.afterTrial !== 'open' && trialOf(s.org)?.over) throw trialOver();
  return s;
}

export function sessionContext(s: Session) {
  const rules = orgRules(s.org);
  return { rules, theme: orgTheme(s.org), employment: contractOn(userEmployment(s.user, rules), toISODate(new Date(), rules.timeZone)) };
}

export type { Db };
