import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addOrg, addUser, call, count, mails, openTestDb, request, signIn } from '../support/app';
import type { Db } from '@/db/client';
import { POST as absence } from '@/app/api/absences/route';
import { GET as journal } from '@/app/api/export/journal/route';
import { GET as file } from '@/app/api/files/[id]/route';
import { PATCH as saveOrg } from '@/app/api/admin/org/route';
import { POST as shifts } from '@/app/api/admin/shifts/route';
import { POST as requestCode } from '@/app/api/auth/request/route';
import { POST as verifyCode } from '@/app/api/auth/verify/route';
import { GET as apiV1 } from '@/app/api/v1/[...path]/route';
import { API_LIMIT, createApiKey } from '@/lib/apikeys';
import { addDays, toISODate } from '@/domain/time';
import { env } from '@/lib/env';
import { autoAdoptPlans } from '@/lib/roster';

let db: Db;
const today = toISODate(new Date(), 'Europe/Vienna');
const contract = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5, 6, 7], startDate: '2026-01-01' };

beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  Object.assign(env, { demo: false, resendApiKey: 'test-key' });
  mails.length = 0;
  request.cookies.clear();
  await db.exec(`delete from zt_login_codes; delete from zt_rate_limits; delete from zt_audit_log; delete from zt_orgs;`);
});

describe('absences', () => {
  it('last three years at most, and very long ones do not slow anything down', async () => {
    const org = await addOrg(db, 'firma');
    const max = await addUser(db, org, 'max@firma.at', { employment: contract });
    await signIn(db, max);
    const sick = (dateFrom: string, dateTo: string) => call(absence, { json: { dateFrom, dateTo, type: 'sick' } });
    expect((await sick('2026-03-01', '9999-12-31')).status).toBe(400);
    expect((await sick('2026-03-01', '2099-12-31')).body.error).toMatch(/drei Jahre/);
    expect((await sick('2026-02-30', '2026-03-05')).status).toBe(400);
    await db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-03-01','9000-12-31','sick','approved')`, [org, max]); // stored earlier
    const start = performance.now();
    expect((await call(journal, { method: 'GET', url: `http://t/?year=2026&month=11&userId=${max}` })).status).toBe(200);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('nightly plan adoption', () => {
  it('goes on with the other companies when one has a problem', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken = await addOrg(db, 'a-kaputt');
    await db.query(`update zt_orgs set time_zone = 'Nirgends/Ort' where id = $1`, [broken]);
    const org = await addOrg(db, 'firma');
    const [a, b] = [await addUser(db, org, 'a@firma.at', { name: 'A', employment: { ...contract, autoAdoptPlan: true } }), await addUser(db, org, 'b@firma.at', { name: 'B', employment: { ...contract, autoAdoptPlan: true } })];
    const day = addDays(today, -2);
    for (const [u, start, end] of [[a, '99:99', '12:00'], [b, '08:00', '12:00']]) await db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status, published) values ($1,$2,$3,$4,$5,0,'published',$6)`, [org, u, day, start, end, JSON.stringify({ userId: u, date: day, start, end, breakMinutes: 0, location: 'office' })]);
    await autoAdoptPlans(db);
    expect(await count(db, `zt_time_entries where user_id = $1`, [b])).toBe(1);
  });
  it('a time zone or a shift time that does not exist is not saved', async () => {
    const org = await addOrg(db, 'firma');
    const boss = await addUser(db, org, 'chef@firma.at', { role: 'owner', employment: contract });
    await signIn(db, boss);
    for (const timeZone of ['', 'Nirgends/Ort']) expect((await call(saveOrg, { method: 'PATCH', json: { timeZone } })).status).toBe(400);
    expect((await call(shifts, { json: { action: 'upsert', shift: { userId: boss, date: addDays(today, 3), start: '99:99', end: '12:00' } } })).status).toBe(400);
  });
});

it('an id that is none is an invalid request, not a server error', async () => {
  const org = await addOrg(db, 'firma');
  await signIn(db, await addUser(db, org, 'chef@firma.at', { role: 'owner' }));
  expect((await call(file, { method: 'GET', params: { id: 'x' } })).status).toBe(400);
});

it('another site cannot sign a visitor in', async () => {
  const res = await verifyCode(new Request('http://t/', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' }, body: '{}' }), { params: {} });
  expect(res.status).toBe(403);
});

describe('one address in several companies', () => {
  const EVA = 'eva@holzer.at';
  const ask = () => call(requestCode, { json: { email: EVA }, xff: '81.10.4.4' });
  const enter = (org?: string) => call(verifyCode, { json: { email: EVA, code: mails.find((m) => m.to === EVA)!.text.match(/\b\d{6}\b/)![0], org }, xff: '81.10.4.4' });
  let trial: string, own: string;
  beforeEach(async () => {
    trial = await addOrg(db, 'fremd');
    await db.query(`update zt_orgs set trial_ends_at = now() + interval '9 days', name = 'Jetzt zahlen' where id = $1`, [trial]);
    await addUser(db, trial, EVA, { name: 'Bitte zahlen' });
    own = await addOrg(db, 'holzer');
  });

  it('the person chooses, and the same code goes on working', async () => {
    await addUser(db, own, EVA, { name: 'Eva' });
    await ask();
    const first = await enter();
    expect(first.body).toEqual({ choose: [{ slug: 'fremd', name: 'Jetzt zahlen', isNew: true, payroll: false }, { slug: 'holzer', name: 'Firma holzer', isNew: true, payroll: false }] });
    expect(await count(db, 'zt_sessions')).toBe(0);
    expect((await enter('gibt-es-nicht')).body.choose).toHaveLength(2);
    expect((await enter('holzer')).body.ok).toBe(true);
    expect((await enter('fremd')).status).toBe(401); // used up
    const { rows } = await db.query<{ org_id: string }>(`select u.org_id from zt_sessions s join zt_users u on u.id = s.user_id`);
    expect(rows).toEqual([{ org_id: own }]);
  });

  it('a company on trial is not named in the mail to somebody who has never been there', async () => {
    await ask();
    expect(mails).toHaveLength(1);
    expect(JSON.stringify(mails[0])).not.toMatch(/zahlen/i);
    await addUser(db, own, EVA, { name: 'Eva' });
    mails.length = 0;
    await ask();
    expect(mails[0].text).toContain('Firma holzer');
  });

  it('wrong codes are not reported to a company the person has never signed in to', async () => {
    await addUser(db, own, EVA, { name: 'Eva' });
    await ask();
    await call(verifyCode, { json: { email: EVA, code: mails[0].text.includes('000000') ? '000001' : '000000' } });
    const { rows } = await db.query<{ org_id: string }>(`select org_id from zt_audit_log where action = 'login.failed'`);
    expect(rows).toEqual([{ org_id: own }]);
  });
});

describe('API for payroll systems', () => {
  it('has a limit per key and says when to go on', async () => {
    const org = await addOrg(db, 'firma');
    const owner = await addUser(db, org, 'chefin@firma.at', { role: 'owner' });
    const keys = [];
    for (const name of ['A', 'B']) keys.push((await createApiKey(db, org, name, ['read:employees'], { id: owner, email: null })).key);
    const ask = (key: string) => apiV1(new Request('http://t/api/v1/employees', { headers: { authorization: `Bearer ${key}` } }), { params: { path: ['employees'] } as never });
    for (let i = 0; i < API_LIMIT.max; i++) expect((await ask(keys[0])).status).toBe(200);
    const res = await ask(keys[0]);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await ask(keys[1])).status).toBe(200);
  });
});
