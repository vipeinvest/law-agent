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

const mailedCode = (email = SARAH) => mails.find((m) => m.to === email && m.template === 'login_code')?.text.match(/\b\d{6}(?:\d{4})?\b/)?.[0]; // ten digits once a limit for short codes is reached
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
    request.cookies.clear(); // from here on somebody else's browser
    await ask(SARAH, '203.0.113.9');
    await db.query(`update zt_rate_limits set count = 1000 where key like '%:mail:%'`);
    expect((await ask(SARAH, '203.0.113.9')).status).toBe(200); // could be the person on a new connection: longer code instead of a lock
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

/** Wrong codes from a connection that is not the person's, until that connection is refused. */
async function strangerUsesUp(xff: string) {
  request.cookies.clear();
  for (let round = 0; round < 3; round++) {
    await ask(SARAH, xff);
    for (let i = 1; i <= 5; i++) await enter(wrong(mailedCode()!, i), SARAH, xff);
  }
  await ask(SARAH, xff);
  expect((await enter('000000', SARAH, xff)).status).toBe(429);
}

describe('login code: others cannot keep a person out', () => {
  it('entries from elsewhere use neither the attempts nor the code of the person', async () => {
    await ask();
    expect((await enter(mailedCode()!)).status).toBe(200);
    await strangerUsesUp('203.0.113.9');
    for (let round = 0; round < 4; round++) {
      mails.length = 0;
      expect((await ask()).status).toBe(200);
      const code = mailedCode()!;
      for (const xff of ['203.0.113.9', `203.0.113.${20 + round}`]) for (let i = 1; i <= 5; i++) expect((await enter(wrong(code, i), SARAH, xff)).status).not.toBe(200);
      expect((await enter(code)).status, `round ${round}`).toBe(200);
      request.cookies.clear();
    }
  });

  it('a new code from elsewhere does not end the one the person has just received', async () => {
    await ask();
    const code = mailedCode()!;
    await db.exec(`update zt_login_codes set created_at = now() - interval '31 minutes'`);
    await ask(SARAH, '203.0.113.9');
    expect(mailedCode()).not.toBe(code);
    expect((await enter(code)).status).toBe(200);
  });

  it('after many wrong codes from elsewhere a person on a new connection still gets in, with a longer code', async () => {
    for (let k = 20; k < 24; k++) await strangerUsesUp(`203.0.113.${k}`);
    await db.exec(`delete from zt_rate_limits where key like 'code:%'`);
    mails.length = 0;
    expect((await ask(SARAH, '91.141.5.5')).body).toEqual({ ok: true, digits: 10 });
    const code = mailedCode()!;
    expect(code).toMatch(/^\d{10}$/);
    expect(mails[0].text).toMatch(/zehnstellig/);
    // wrong entries, short or long, do not lock the long code
    for (let i = 0; i < 20; i++) {
      expect((await enter(wrong(code, i), SARAH, '203.0.113.20')).status).not.toBe(200);
      expect((await enter('0123456789', SARAH, '91.141.5.5')).status).toBe(401);
    }
    expect((await enter(code, SARAH, '91.141.5.5')).status).toBe(200);
  });

  it('many requests from elsewhere do not stop a person on a new connection from getting a code', async () => {
    for (let k = 20; k < 24; k++) for (let i = 0; i < 5; i++) await ask(SARAH, `203.0.113.${k}`);
    // the last mail is recent: its code goes on working, no further mail
    expect((await ask(SARAH, '91.141.5.5')).body).toEqual({ ok: true, repeated: true });
    expect((await enter(mailedCode()!, SARAH, '91.141.5.5')).status).toBe(200);
    // later the old code is gone: a new one is sent
    await db.exec(`update zt_login_codes set expires_at = now() - interval '1 minute', created_at = now() - interval '20 minutes'`);
    await db.exec(`update zt_rate_limits set resets_at = resets_at - interval '20 minutes'`);
    request.cookies.clear();
    mails.length = 0;
    expect((await ask(SARAH, '91.141.5.6')).status).toBe(200);
    expect((await enter(mailedCode()!, SARAH, '91.141.5.6')).status).toBe(200);
  });

  it('mails per address stay limited, however many connections ask', async () => {
    for (let k = 1; k <= 60; k++) expect((await ask(SARAH, `10.1.${k}.1`)).status).toBe(200);
    expect(mails.length).toBeLessThanOrEqual(21);
  });

  it('a device on which the person has signed in keeps short codes on any connection', async () => {
    await ask();
    await enter(mailedCode()!);
    await call(logout);
    const device = request.cookies.get('zt_device')!;
    expect(device).toBeTruthy();
    expect(device).not.toContain('sarah');
    for (let k = 20; k < 24; k++) await strangerUsesUp(`203.0.113.${k}`);
    request.cookies.set('zt_device', device);
    mails.length = 0;
    expect((await ask(SARAH, '91.141.5.5')).body).toEqual({ ok: true });
    const code = mailedCode()!;
    expect(code).toMatch(/^\d{6}$/);
    expect((await enter(code, SARAH, '91.141.5.5')).status).toBe(200);
    // the cookie counts only for this person and only when we have signed it
    request.cookies.set('zt_device', device.replace(/.$/, (c) => (c === '0' ? '1' : '0')));
    expect((await ask(SARAH, '91.141.5.7')).body.digits).toBe(10);
  });

  it('a device shared by several people is remembered for each of them', async () => {
    const people = ['tab1@firma.at', 'tab2@firma.at', 'tab3@firma.at'];
    for (const p of people) {
      await addUser(db, org, p);
      await ask(p);
      expect((await enter(mailedCode(p)!, p)).status).toBe(200);
    }
    const { knownDevice } = await import('@/lib/device');
    const cookie = request.cookies.get('zt_device')!;
    for (const p of people) expect(knownDevice(cookie, p)).toBeTruthy();
    expect(knownDevice(cookie, SARAH)).toBeNull();
    expect(knownDevice('x.y.z~~', SARAH)).toBeNull();
  });

  it('a Cloudflare address does not count as one connection', async () => {
    const EDGE = '172.70.1.1';
    for (let i = 0; i < 101; i++) expect((await enter('000000', 'nobody@example.com', EDGE)).status).toBe(401);
    await ask(SARAH, EDGE);
    for (let i = 1; i <= 7; i++) await enter(wrong(mailedCode()!, i), SARAH, EDGE);
    expect((await enter(mailedCode()!, SARAH, EDGE)).status).toBe(200);
  });

  it('on a connection others have used up, a new code helps at once', async () => {
    for (let i = 0; i < 101; i++) await enter('000000', 'nobody@example.com');
    await ask();
    const code = mailedCode()!;
    expect(code).toMatch(/^\d{10}$/);
    const short = await enter('000000');
    expect(short.status).toBe(429);
    expect(short.body.error).toMatch(/neuen Code anfordern.*zehnstellig/);
    expect((await enter(code)).status).toBe(200);
  });
});

describe('login code: message at the limit', () => {
  const VALID = /Ein bereits gesendeter Code gilt weiter/;
  it('refers to an earlier code only while there is one that can be entered', async () => {
    for (let i = 0; i < 5; i++) await ask();
    expect((await ask()).body.error).toMatch(VALID);
    for (let i = 1; i <= 5; i++) await enter(wrong(mailedCode()!, i));
    const tried = await ask();
    expect(tried.status).toBe(429);
    expect(tried.body.error).not.toMatch(VALID);
  });
  it('gives only the waiting time when the code has expired', async () => {
    for (let i = 0; i < 5; i++) await ask();
    await db.exec(`update zt_login_codes set expires_at = now() - interval '1 second'; update zt_rate_limits set resets_at = resets_at - interval '11 minutes'`);
    const r = await ask();
    expect(r.status).toBe(429);
    expect(r.body.error).toBe('Zu viele Codes angefordert. Bitte in 4 Minuten erneut versuchen.');
  });
});

describe('login code: parallel requests', () => {
  it('give one code, not several', async () => {
    await Promise.all([ask(), ask(), ask()]);
    expect(new Set(mails.map((m) => m.text)).size).toBe(1);
    expect(await count(db, `zt_login_codes where email = $1`, [SARAH])).toBe(1);
  });
});

describe('health check', () => {
  it('warns, without failing, when the client address is a Cloudflare address', async () => {
    const { GET } = await import('@/app/api/health/route');
    const { resetProxyWarning } = await import('@/lib/client-ip');
    resetProxyWarning();
    expect((await call(GET, { method: 'GET', xff: OFFICE })).body.warnings).toEqual([]);
    const r = await call(GET, { method: 'GET', xff: '172.70.1.1' });
    expect(r.status).toBe(200);
    expect(r.body.warnings.join()).toMatch(/TRUSTED_PROXY_COUNT/);
    // also seen later, when the check itself comes from inside
    expect((await call(GET, { method: 'GET' })).body.warnings).toHaveLength(1);
    resetProxyWarning();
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
