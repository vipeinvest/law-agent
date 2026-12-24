import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addOrg, addUser, call, count, mails, openTestDb, request } from '../support/app';
import type { Db } from '@/db/client';
import { POST as requestCode } from '@/app/api/auth/request/route';
import { POST as verifyCode } from '@/app/api/auth/verify/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { env } from '@/lib/env';

let db: Db;
let org: string;
const OFFICE = '81.10.1.1';
const SARAH = 'sarah.mayer@firma.at';

beforeAll(async () => {
  db = await openTestDb();
  org = await addOrg(db, 'firma');
  await addUser(db, org, SARAH);
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  env.demo = false;
  env.resendApiKey = 'test-key';
  mails.length = 0;
  request.cookies.clear();
  await db.exec(`delete from zt_login_codes; delete from zt_sessions; delete from zt_audit_log;`);
  if (await count(db, `pg_tables where tablename = 'zt_rate_limits'`)) await db.exec(`delete from zt_rate_limits`);
});

const mailedCode = (email = SARAH) => mails.find((m) => m.to === email && m.template === 'login_code')?.text.match(/\b\d{6}\b/)?.[0];
const wrong = (code: string, i = 1) => String((Number(code) + i) % 1_000_000).padStart(6, '0');
const ask = (email = SARAH, xff = OFFICE) => call(requestCode, { json: { email }, xff });
const enter = (code: string, email = SARAH, xff = OFFICE) => call(verifyCode, { json: { email, code }, xff });

describe('login code: attempts', () => {
  it('checks at most five codes, also when they arrive at the same time', async () => {
    await ask();
    const code = mailedCode()!;
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => enter(wrong(code, i + 1))));
    expect(res.every((r) => r.status !== 200)).toBe(true);
    expect(res.filter((r) => r.body.error === 'Der Code ist nicht korrekt.')).toHaveLength(5);
    const late = await enter(code);
    expect(late.status).not.toBe(200);
    expect(late.body.error).toMatch(/Zu viele Versuche/);
    expect(await count(db, 'zt_sessions')).toBe(0);
  });

  it('a correct code opens exactly one session', async () => {
    await ask();
    const code = mailedCode()!;
    const res = await Promise.all([enter(code), enter(code), enter(code)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 401, 401]);
    expect(await count(db, 'zt_sessions')).toBe(1);
    expect((await enter(code)).status).toBe(401);
  });

  it('limits wrong codes per address across several requested codes and says when to retry', async () => {
    let checked = 0;
    let last = { status: 0, body: {} as any, res: new Response() };
    for (let round = 0; round < 40; round++) {
      const ip = `10.${round}.0.1`; // every round from another connection
      await ask(SARAH, ip);
      const code = mailedCode()!;
      for (let i = 1; i <= 5; i++) {
        last = await enter(wrong(code, i), SARAH, ip);
        if (last.body.error === 'Der Code ist nicht korrekt.') checked++;
      }
    }
    expect(checked).toBeLessThanOrEqual(60);
    // the budget stays used up with a fresh code
    await db.exec(`delete from zt_rate_limits where key like 'code:%'`);
    await ask(SARAH, '10.99.0.1');
    last = await enter(wrong(mailedCode()!), SARAH, '10.99.0.1');
    expect(last.status).toBe(429);
    expect(last.body.error).toMatch(/Zu viele .*(Minute|Stunde)/);
    expect(Number(last.res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('foreign attempts do not lock out a person at an address they have used before', async () => {
    await ask();
    expect((await enter(mailedCode()!)).status).toBe(200);
    await call(logout); // signing out does not make the connection unknown
    await db.query(`update zt_rate_limits set count = 1000 where key like '%:mail:%'`);
    await ask(SARAH, '203.0.113.9');
    await db.query(`update zt_rate_limits set count = 1000 where key like '%:mail:%'`);
    expect((await ask(SARAH, '203.0.113.9')).status).toBe(429);
    expect((await ask()).status).toBe(200);
    expect((await enter(mailedCode()!)).status).toBe(200);
  });

  it('limits wrong codes per connection', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 110; i++) statuses.push((await enter('000000', `jemand${i}@firma.at`, '203.0.113.7')).status);
    expect(statuses[0]).toBe(401);
    expect(statuses.at(-1)).toBe(429);
    expect((await enter('000000', 'jemand@firma.at')).status).toBe(401);
  });

  it('writes failed logins to the audit log', async () => {
    await ask();
    await enter(wrong(mailedCode()!));
    const { rows } = await db.query<{ org_id: string; actor_email: string; ip: string }>(`select org_id, actor_email, ip from zt_audit_log where action = 'login.failed'`);
    expect(rows).toEqual([{ org_id: org, actor_email: SARAH, ip: OFFICE }]);
  });
});

describe('login code: requests', () => {
  it('a whole office behind one connection gets its codes', async () => {
    for (let i = 0; i < 60; i++) {
      const email = `kollege${i}@firma.at`;
      await addUser(db, org, email);
      expect((await ask(email)).status).toBe(200);
      expect(mailedCode(email), email).toBeTruthy();
    }
  });

  it('says honestly when no further code is sent, the same way for unknown addresses', async () => {
    const run = async (email: string) => {
      const out = [];
      for (let i = 0; i < 6; i++) out.push(await ask(email));
      return out;
    };
    const known = await run(SARAH);
    const unknown = await run('niemand@firma.at');
    expect(known.slice(0, 5).every((r) => r.status === 200)).toBe(true);
    expect(mails.filter((m) => m.to === SARAH)).toHaveLength(5);
    expect(known[5].status).toBe(429);
    expect(known[5].body.error).toMatch(/Zu viele .* in (etwa )?\d+ (Minuten|Minute) /);
    expect(unknown.map((r) => [r.status, r.body])).toEqual(known.map((r) => [r.status, r.body]));
  });

  it('wrong codes look the same for unknown addresses', async () => {
    const run = async (email: string) => {
      await ask(email);
      const out: unknown[] = [];
      for (let i = 0; i < 6; i++) out.push((await enter(email === SARAH ? wrong(mailedCode()!) : '000000', email)).body.error);
      return out;
    };
    expect(await run('niemand@firma.at')).toEqual(await run(SARAH));
  });

  it('an invented first entry in the forwarded header does not lift a limit', async () => {
    for (let i = 0; i < 5; i++) await ask(SARAH, `1.2.3.${i}, ${OFFICE}`);
    expect((await ask(SARAH, `9.9.9.9, ${OFFICE}`)).status).toBe(429);
  });

  it('requests from elsewhere do not keep a person out', async () => {
    for (let i = 0; i < 8; i++) await ask(SARAH, '203.0.113.9');
    expect((await ask()).status).toBe(200);
    expect((await enter(mailedCode()!)).status).toBe(200);
  });

  it('asking again repeats a code that is still valid', async () => {
    await ask();
    const first = mailedCode()!;
    await ask(SARAH, '203.0.113.9');
    await ask();
    expect(mailedCode()).toBe(first);
    expect((await enter(first)).status).toBe(200);
    await ask();
    expect(mails).toHaveLength(4);
    expect((await enter(first)).status).not.toBe(200);
  });
});

describe('login code: display', () => {
  it('is part of the answer only in demo mode', async () => {
    expect((await ask()).body).toEqual({ ok: true });
    env.demo = true;
    expect((await ask()).body.demoCode).toMatch(/^\d{6}$/);
  });

  it('without a mail service a non-demo server refuses the request', async () => {
    env.resendApiKey = '';
    const r = await ask();
    expect(r.status).toBe(503);
    expect(r.body.error).toMatch(/E-Mail/);
    expect(JSON.stringify(r.body)).not.toMatch(/\d{6}/);
    env.demo = true;
    expect((await ask()).status).toBe(200);
  });
});
