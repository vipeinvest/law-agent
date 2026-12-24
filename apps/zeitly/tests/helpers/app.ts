/** Test bench: PGlite database behind the real route handlers, with one company and signed-in users. */
import { inflateSync } from 'node:zlib';
import { vi } from 'vitest';
import { createDb, type Db } from '@/db/client';
import { migrate } from '@/db/migrate';
import { localDateTimeToInstant } from '@/domain/time';
import type { Session } from '@/lib/auth';
import { hmac } from '@/lib/crypto';
import { env } from '@/lib/env';
import type { OrgRow, UserRow } from '@/lib/org';

export const TZ = 'Europe/Vienna';
const cookieJar: { token: string | null } = { token: null };

/** Use as `vi.mock('next/headers', () => nextHeadersMock())`. */
export function nextHeadersMock() {
  return {
    cookies: () => ({ get: () => (cookieJar.token ? { value: cookieJar.token } : undefined) }),
    headers: () => new Headers({ 'x-forwarded-for': '10.0.0.1' }),
  };
}

type Handler = (req: Request, ctx: { params: Record<string, string> }) => Promise<Response>;

export interface Bench {
  db: Db;
  orgId: string;
  /** Employee without any booking yet; 40 h, Mon–Fri, starts 2026-09-01. */
  addUser(role: UserRow['role'], name: string, employment?: Record<string, unknown>, managerId?: string | null): Promise<string>;
  session(userId: string): Promise<Session>;
  user(userId: string): Promise<UserRow>;
  org(): Promise<OrgRow>;
  as(userId: string | null): Promise<void>;
  call(handler: Handler, opts?: { method?: string; url?: string; body?: unknown; params?: Record<string, unknown>; headers?: Record<string, string> }): Promise<{ status: number; body: any; res: Response }>;
  entry(userId: string, date: string, start: string, end: string, breakMinutes?: number, projectId?: string | null): Promise<string>;
  close(): Promise<void>;
}

export async function createBench(): Promise<Bench> {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const db = await createDb({ kind: 'pglite' });
  await migrate(db);
  (globalThis as { __zeitlyDb?: Promise<Db> }).__zeitlyDb = Promise.resolve(db);
  const orgId = (await db.query<{ id: string }>(`insert into zt_orgs (slug, name, legal_name, address, payroll_email, settings) values ('probe', 'Probe GmbH', 'Probe GmbH', 'Testweg 1, 1010 Wien', 'lohn@example.at', '{"normalWeeklyMinutes":2400}') returning id`)).rows[0].id;
  let n = 0;
  const bench: Bench = {
    db,
    orgId,
    async addUser(role, name, employment = {}, managerId = null) {
      const emp = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2026-09-01', ...employment };
      const { rows } = await db.query<{ id: string }>(`insert into zt_users (org_id, email, name, role, personnel_no, employment, manager_id) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [orgId, `person${++n}@example.at`, name, role, `P-${n}`, JSON.stringify(emp), managerId]);
      await db.query(`insert into zt_sessions (user_id, token_hash, expires_at) values ($1,$2, now() + interval '1 day')`, [rows[0].id, hmac(env.sessionSecret || 'dev', `token-${rows[0].id}`)]);
      return rows[0].id;
    },
    async user(userId) {
      return (await db.query<UserRow>(`select * from zt_users where id = $1`, [userId])).rows[0];
    },
    async org() {
      return (await db.query<OrgRow>(`select * from zt_orgs where id = $1`, [orgId])).rows[0];
    },
    async session(userId) {
      return { user: await bench.user(userId), org: await bench.org(), sessionId: 'test' };
    },
    async as(userId) {
      cookieJar.token = userId ? `token-${userId}` : null;
    },
    async call(handler, opts = {}) {
      const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
      const req = new Request(`http://localhost${opts.url ?? '/'}`, { method, headers: { 'content-type': 'application/json', ...opts.headers }, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
      const res = await handler(req, { params: (opts.params ?? {}) as Record<string, string> });
      const copy = res.clone();
      const body = (res.headers.get('content-type') ?? '').includes('json') ? await copy.json() : null;
      return { status: res.status, body, res };
    },
    async entry(userId, date, start, end, breakMinutes = 0, projectId = null) {
      const { rows } = await db.query<{ id: string }>(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, project_id, source, created_by) values ($1,$2,$3,$4,$5,$6,$7,'manual',$2) returning id`, [orgId, userId, date, localDateTimeToInstant(date, start, TZ), localDateTimeToInstant(date, end, TZ), breakMinutes, projectId]);
      return rows[0].id;
    },
    async close() {
      cookieJar.token = null;
      (globalThis as { __zeitlyDb?: Promise<Db> }).__zeitlyDb = undefined;
      await db.close();
    },
  };
  return bench;
}

/** Text of a PDF written by pdf-lib with the standard fonts (one line per drawn string). */
export function pdfText(pdf: Uint8Array): string {
  const buf = Buffer.from(pdf);
  const out: string[] = [];
  let pos = 0;
  for (;;) {
    const s = buf.indexOf('stream', pos);
    if (s < 0) break;
    const start = buf[s + 6] === 13 ? s + 8 : s + 7;
    const end = buf.indexOf('endstream', start);
    if (end < 0) break;
    let content = '';
    try {
      content = inflateSync(buf.subarray(start, end)).toString('latin1');
    } catch {
      content = '';
    }
    for (const m of content.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) out.push(Buffer.from(m[1], 'hex').toString('latin1'));
    pos = end + 9;
  }
  return out.join('\n');
}
