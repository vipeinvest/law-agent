/**
 * Route-level tests: real handlers against a fresh database, with request headers/cookies and mail replaced.
 * ZEITLY_TEST_PG_URL (an empty throw-away Postgres) runs the same tests against real Postgres instead of PGlite.
 */
import { vi } from 'vitest';
import type { Db } from '@/db/client';
import type { MailInput } from '@/lib/mail';

export const request = { headers: new Headers(), cookies: new Map<string, string>() };
export const mails: MailInput[] = [];

vi.mock('next/headers', () => ({
  headers: () => request.headers,
  cookies: () => ({
    get: (name: string) => (request.cookies.has(name) ? { name, value: request.cookies.get(name)! } : undefined),
    set: (name: string, value: string) => void request.cookies.set(name, value),
    delete: (name: string) => void request.cookies.delete(name),
  }),
}));
vi.mock('@/lib/mail', async (original) => ({
  ...(await original<typeof import('@/lib/mail')>()),
  sendMail: async (m: MailInput) => {
    mails.unshift(m);
    return { ok: true, id: 'test' };
  },
}));

export async function openTestDb(): Promise<Db> {
  const { createDb } = await import('@/db/client');
  const { migrate } = await import('@/db/migrate');
  const url = process.env.ZEITLY_TEST_PG_URL;
  const db = await createDb(url ? { kind: 'pg', url } : { kind: 'pglite' });
  if (url) await db.exec(`drop schema public cascade; create schema public;`);
  await migrate(db);
  (globalThis as { __zeitlyDb?: Promise<Db> }).__zeitlyDb = Promise.resolve(db);
  return db;
}

type Handler = (req: Request, ctx: { params: Record<string, string> }) => Promise<Response>;

/** Calls a route handler as a client with the given forwarded-for header (as the proxy hands it over). */
export async function call(fn: Handler, opts: { method?: string; url?: string; json?: unknown; form?: FormData; params?: Record<string, string>; xff?: string; auth?: string; browser?: string } = {}): Promise<{ status: number; body: any; res: Response }> {
  request.headers = new Headers({ ...(opts.xff && { 'x-forwarded-for': opts.xff }), ...(opts.browser && { 'accept-language': opts.browser }) });
  const init: RequestInit = { method: opts.method ?? 'POST' };
  if (opts.json !== undefined) init.body = JSON.stringify(opts.json);
  if (opts.form) init.body = opts.form;
  if (opts.auth) init.headers = { authorization: opts.auth };
  const res = await fn(new Request(opts.url ?? 'http://test.local/', init), { params: opts.params ?? {} });
  const text = await res.clone().text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // binary or plain text
  }
  return { status: res.status, body, res };
}

export async function addOrg(db: Db, slug: string): Promise<string> {
  return (await db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ($1, $2) returning id`, [slug, `Firma ${slug}`])).rows[0].id;
}
export async function addUser(db: Db, orgId: string, email: string, u: { name?: string; role?: string; active?: boolean; personnelNo?: string; employment?: unknown } = {}): Promise<string> {
  const { rows } = await db.query<{ id: string }>(`insert into zt_users (org_id, email, name, role, active, personnel_no, employment) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [orgId, email, u.name ?? 'Test Person', u.role ?? 'employee', u.active ?? true, u.personnelNo ?? null, JSON.stringify(u.employment ?? {})]);
  return rows[0].id;
}
/** Signs the user in directly (session row + cookie), without the mail code. */
export async function signIn(db: Db, userId: string): Promise<void> {
  const [{ hmac, randomToken }, { env }] = await Promise.all([import('@/lib/crypto'), import('@/lib/env')]);
  const token = randomToken(32);
  await db.query(`insert into zt_sessions (user_id, token_hash, expires_at, email) select $1, $2, now() + interval '1 day', email from zt_users where id = $1`, [userId, hmac(env.sessionSecret, token)]);
  request.cookies.set('zt_session', token);
}
export async function count(db: Db, sql: string, params: unknown[] = []): Promise<number> {
  return (await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`, params)).rows[0].n;
}
