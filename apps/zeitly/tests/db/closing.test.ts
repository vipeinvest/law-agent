/** Closing a company: announced, taken back, deleted on the day with everything in it, and confirmed. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { call, mails, openTestDb, provider, signIn } from '../support/app';
import type { Db } from '@/db/client';
import { seedDemo } from '@/db/seed-demo';
import { PRODUCTION_ORGS, seedProduction } from '@/db/seed-production';
import { runHousekeeping } from '@/lib/maintenance';
import { env } from '@/lib/env';
import { closingWarning, deleteClosed, tellOfClosing } from '@/lib/closing';
import { placeOrder } from '@/lib/orders';
import { POST as close } from '@/app/api/admin/close/route';
import { GET as companies, POST as operator } from '@/app/api/internal/orgs/route';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const before = { ...env }; // set by the tests
let db: Db;
let org: string, owner: string, admin: string, staff: string[];
const one = async <T = any>(sql: string, params: unknown[] = []) => (await db.query<any>(sql, params)).rows[0] as T;
const state = () => one<{ closes_at: string | null; closing_by: string | null }>(`select closes_at, closing_by from zt_orgs where id = $1`, [org]);
const due = () => db.query(`update zt_orgs set closes_at = now() - interval '1 hour' where id = $1`, [org]);
const asOperator = (json: unknown) => call(operator, { json, auth: 'Bearer betreiber-geheimnis-1234' });
const tables = async () => (await db.query<{ t: string }>(`select table_name as t from information_schema.tables where table_schema = 'public' and table_name like 'zt\\_%' order by 1`)).rows.map((r) => r.t);
const NAMED = `exists (select 1 from unnest($1::text[]) i where x::text like '%' || i || '%')`;
/** Rows of every table that name one of these ids or addresses anywhere, */
async function traces(ids: string[]): Promise<Record<string, number>> {
  const found: Record<string, number> = {};
  for (const t of await tables()) {
    const { n } = await one(`select count(*)::int as n from ${t} x where ${NAMED}`, [ids]);
    if (n) found[t] = n;
  }
  return found;
}
/** and the content of all other rows. */
async function others(ids: string[]): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const t of await tables()) found[t] = (await one(`select count(*) || ' ' || md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from ${t} x where not ${NAMED}`, [ids])).h;
  return found;
}

beforeAll(async () => {
  process.env.OPERATOR_SECRET = 'betreiber-geheimnis-1234';
  db = await openTestDb();
  await seedDemo(db);
  org = (await one(`select id from zt_orgs where slug = 'steinerfood'`)).id;
  staff = (await db.query<{ id: string }>(`select id from zt_users where org_id = $1`, [org])).rows.map((r) => r.id);
  owner = (await one(`select id from zt_users where org_id = $1 and role = 'owner'`, [org])).id;
  admin = (await one(`select id from zt_users where org_id = $1 and role = 'admin'`, [org])).id;
});
beforeEach(async () => {
  Object.assign(env, before);
  await db.query(`update zt_orgs set trial_ends_at = now() - interval '3 days', closes_at = null, closing_by = null, closing_told = null, closing_kept_at = null where id = $1`, [org]);
  await db.query(`delete from zt_orders`);
  await db.query(`delete from zt_rate_limits`);
  await db.query(`update zt_users set last_login_at = now() where org_id = $1`, [org]);
  provider.ok = true;
  mails.length = 0;
});
afterEach(() => void Object.assign(env, before));
afterAll(() => db.close?.());

it('only an owner, only with the name, and with a contract only the operator', async () => {
  await signIn(db, admin);
  expect((await call(close, { json: { action: 'close', name: 'STEINERfood GmbH' } })).status).toBe(401);
  await signIn(db, owner);
  expect((await call(close, { json: { action: 'close', name: 'Steiner' } })).status).toBe(400);
  await db.query(`update zt_orgs set trial_ends_at = null where id = $1`, [org]);
  await signIn(db, owner);
  expect((await call(close, { json: { action: 'close', name: 'STEINERfood GmbH' } })).body.error).toContain(env.operatorEmail);
  expect((await state()).closes_at).toBeNull();
  expect(mails).toHaveLength(0);
});

it('is announced 30 days ahead, told to all owners and the operator, and can be taken back', async () => {
  await signIn(db, owner);
  expect((await call(close, { json: { action: 'close', name: ' steinerfood gmbh ' } })).status).toBe(200);
  const { days, hour } = await one(`select (closes_at at time zone 'Europe/Vienna')::date - (now() at time zone 'Europe/Vienna')::date as days, to_char(closes_at at time zone 'Europe/Vienna', 'HH24:MI') as hour from zt_orgs where id = $1`, [org]);
  expect([days, hour]).toEqual([31, '00:00']); // 30 whole days are left
  expect(mails.map((m) => m.to).sort()).toEqual(['inge.steiner@steinerfood.com', env.operatorEmail].sort());
  expect(mails.find((m) => m.to?.startsWith('inge'))!.text).toContain('/admin/einstellungen#firma-loeschen');
  expect(await deleteClosed(db)).toBe(0);
  expect((await call(close, { json: { action: 'close', name: 'STEINERfood GmbH' } })).status).toBe(409);
  // no contract is begun or confirmed in the meantime, and the trial does not go on
  expect((await asOperator({ action: 'extend', slug: 'steinerfood', days: 90 })).status).toBe(409);
  expect((await asOperator({ action: 'activate', slug: 'steinerfood' })).status).toBe(409);
  Object.assign(env, { priceText: '4 € je Person', demo: true });
  const session = { user: await one(`select * from zt_users where id = $1`, [owner]), org: await one(`select * from zt_orgs where id = $1`, [org]) } as never;
  await expect(placeOrder(db, session, { id: owner, email: 'x', ip: null }, { company: 'X', address: 'Y', uid: null, billingEmail: 'r@x.at', price: '4 € je Person', terms: '' } as never)).rejects.toThrow('Löschung vorgemerkt');

  mails.length = 0;
  expect((await call(close, { json: { action: 'keep' } })).status).toBe(200);
  expect(await state()).toEqual({ closes_at: null, closing_by: null });
  expect(mails[0].text).toContain('zurückgenommen');
  expect((await call(close, { json: { action: 'keep' } })).status).toBe(409);
  const { rows } = await db.query<{ action: string }>(`select action from zt_audit_log where org_id = $1 and action like 'org.closing%' order by id`, [org]);
  expect(rows.map((r) => r.action)).toEqual(['org.closing', 'org.closing_undone']);
});

it('the operator ends a contract, which the company cannot take back by itself', async () => {
  await db.query(`update zt_orgs set trial_ends_at = null where id = $1`, [org]);
  expect((await call(operator, { json: { action: 'close', slug: 'steinerfood' }, auth: 'Bearer falsch' })).status).toBe(401);
  expect((await asOperator({ action: 'close', slug: 'gibt-es-nicht' })).status).toBe(404);
  expect((await asOperator({ action: 'close', slug: 'steinerfood', days: 14 })).body).toMatchObject({ closesAt: expect.any(String), ownerTold: true });
  expect(mails).toHaveLength(1);
  expect(mails[0].text).toContain('antworte bitte gleich');
  expect((await call(companies, { method: 'GET', auth: 'Bearer betreiber-geheimnis-1234' })).body.orgs.find((o: { slug: string }) => o.slug === 'steinerfood')).toMatchObject({ closing_by: 'operator' });
  await signIn(db, owner);
  expect((await call(close, { json: { action: 'keep' } })).status).toBe(409);
  expect((await asOperator({ action: 'keep', slug: 'steinerfood' })).status).toBe(200);
  expect((await state()).closes_at).toBeNull();
});

it('reminds once in the last week', async () => {
  await db.query(`update zt_orgs set closes_at = now() + interval '9 days', closing_by = 'owner' where id = $1`, [org]);
  expect(await tellOfClosing(db)).toEqual({ announced: 0, reminded: 0, failed: 0 });
  await db.query(`update zt_orgs set closes_at = now() + interval '5 days' where id = $1`, [org]);
  expect(await tellOfClosing(db)).toEqual({ announced: 0, reminded: 1, failed: 0 });
  expect(await tellOfClosing(db)).toEqual({ announced: 0, reminded: 0, failed: 0 });
  expect(mails).toHaveLength(1);
});

it('trials that ended long ago are only announced where the operator wants it, and not again right after they were kept', async () => {
  await db.query(`update zt_orgs set trial_ends_at = now() - interval '100 days' where id = $1`, [org]);
  expect((await tellOfClosing(db)).announced).toBe(0);
  Object.assign(env, { trialCloseDays: 90 });
  await db.query(`insert into zt_orders (org_id, company, address, billing_email, ordered_by, price_text, terms_version, people) values ($1,'X','Y','r@x.at','Inge','4 €','1',5)`, [org]);
  expect((await tellOfClosing(db)).announced).toBe(0); // it waits for the operator
  await db.query(`delete from zt_orders`);
  expect((await tellOfClosing(db)).announced).toBe(1);
  expect((await state()).closing_by).toBe('trial');
  await signIn(db, owner);
  expect((await call(close, { json: { action: 'keep' } })).status).toBe(200);
  expect((await tellOfClosing(db)).announced).toBe(0);
  await db.query(`update zt_orgs set closing_kept_at = now() - interval '91 days' where id = $1`, [org]);
  expect((await tellOfClosing(db)).announced).toBe(1);
});

it('a trial is not announced before somebody has heard of it', async () => {
  Object.assign(env, { trialCloseDays: 90 });
  await db.query(`update zt_orgs set trial_ends_at = now() - interval '100 days' where id = $1`, [org]);
  await db.query(`delete from zt_audit_log`);
  provider.ok = false;
  expect(await tellOfClosing(db)).toEqual({ announced: 0, reminded: 0, failed: 1 });
  expect(await state()).toEqual({ closes_at: null, closing_by: null });
  expect(await one(`select count(*)::int as n from zt_audit_log where org_id = $1 and action = 'org.closing'`, [org])).toEqual({ n: 0 });
  // the app went down before the mail: never deleted without it, and announced anew
  await db.query(`update zt_orgs set closes_at = now() - interval '1 hour', closing_by = 'trial', closing_announced = null, updated_at = now() - interval '2 hours' where id = $1`, [org]);
  expect(await deleteClosed(db)).toBe(0);
  provider.ok = true;
  expect((await tellOfClosing(db)).announced).toBe(1);
  expect(await one(`select closes_at > now() + interval '30 days' as later, closing_announced is not null as told from zt_orgs where id = $1`, [org])).toEqual({ later: true, told: true });
});

it('a contract, an order or a longer trial that came in between wins over the deletion, and the operator hears of it', async () => {
  const contract = async (by: string, change: string) => {
    await db.query(`update zt_orgs set closes_at = now() - interval '2 days', closing_by = $2, trial_ends_at = now() - interval '200 days' where id = $1`, [org, by]);
    await db.query(change, [org]);
    expect(await deleteClosed(db), change).toBe(0);
    await db.query(`delete from zt_orders`);
  };
  await contract('owner', `update zt_orgs set trial_ends_at = null where id = $1`);
  await contract('trial', `update zt_orgs set trial_ends_at = null where id = $1`);
  await contract('trial', `update zt_orgs set trial_ends_at = now() + interval '9 days' where id = $1`);
  await contract('trial', `insert into zt_orders (org_id, company, address, billing_email, ordered_by, price_text, terms_version, people) values ($1,'X','Y','r@x.at','Inge','4 €','1',5)`);
  expect(await closingWarning(db)).toMatch(/^1 company was not deleted/);
  await tellOfClosing(db);
  await tellOfClosing(db);
  expect(mails.map((m) => [m.to, m.subject])).toEqual([[env.operatorEmail, 'Fairhours: Löschung nicht ausgeführt']]);
});

it('mails go only to owners who have been there, and only some a day', async () => {
  await db.query(`insert into zt_users (org_id, email, name, role) values ($1,'fremd@example.org','Fremd','owner')`, [org]);
  await signIn(db, owner);
  for (let i = 0; i < 5; i++) {
    expect((await call(close, { json: { action: 'close', name: 'STEINERfood GmbH' } })).status).toBe(200);
    expect((await call(close, { json: { action: 'keep' } })).status).toBe(200);
  }
  expect((await call(close, { json: { action: 'close', name: 'STEINERfood GmbH' } })).status).toBe(429);
  expect(mails.some((m) => m.to === 'fremd@example.org')).toBe(false);
  await db.query(`delete from zt_users where email = 'fremd@example.org'`);
});

it('deletes every trace on the day, leaves other companies as they are, and confirms it in writing', async () => {
  const theirs = [org, ...staff, 'lukas.brandstaetter@'];
  expect(Object.keys(await traces(theirs)).length).toBeGreaterThan(15);
  await due();
  mails.length = 0;
  const was = await others(theirs);
  expect(was.zt_users).not.toMatch(/^0 /);
  expect((await Promise.all([deleteClosed(db), deleteClosed(db)])).sort()).toEqual([0, 1]); // two runs at the same time
  expect(await traces(theirs)).toEqual({ zt_closed_orgs: 1 });
  expect(await others(theirs)).toEqual(was);
  expect(mails.map((m) => m.to)).toEqual(['inge.steiner@steinerfood.com']);
  expect(mails[0].orgId).toBeNull();
  const proof = await one(`select * from zt_closed_orgs where org_id = $1`, [org]);
  expect(proof).toMatchObject({ slug: 'steinerfood', people: staff.length, tell: [] });
  expect(proof.told_at).toBeTruthy();
  expect(await deleteClosed(db)).toBe(0);
  expect(mails).toHaveLength(1);
  expect((await call(close, { json: { action: 'keep' } })).status).toBe(401); // nobody is signed in there any more

  // a mail that did not go out is tried again; a log line written while the company went is swept up; it does not come back with the next start
  await db.query(`update zt_closed_orgs set told_at = null, tell = '{inge.steiner@steinerfood.com}'`);
  provider.ok = false;
  await deleteClosed(db);
  expect(await one(`select tell, told_at from zt_closed_orgs`)).toEqual({ tell: ['inge.steiner@steinerfood.com'], told_at: null });
  await db.query(`update zt_closed_orgs set told_at = now() - interval '2 hours'`); // the app went down while it was being sent
  await db.query(`insert into zt_audit_log (org_id, actor_email, action, entity) values ($1,'inge.steiner@steinerfood.com','login','user')`, [org]);
  provider.ok = true;
  expect((await runHousekeeping(db)).companiesDeleted).toBe(0);
  expect(mails).toHaveLength(2);
  expect(await traces(theirs)).toEqual({ zt_closed_orgs: 1 });
  expect(PRODUCTION_ORGS.map((o) => o.slug)).toContain('steinerfood');
  await seedProduction(db);
  expect(await one(`select count(*)::int as n from zt_orgs where slug = 'steinerfood'`)).toEqual({ n: 0 });

  // given up after two weeks: the operator is told, the address is gone
  await db.query(`update zt_closed_orgs set told_at = null, tell = '{inge.steiner@steinerfood.com}', deleted_at = now() - interval '15 days'`);
  mails.length = 0;
  await deleteClosed(db);
  expect(mails.map((m) => [m.to, m.subject])).toEqual([[env.operatorEmail, 'Bestätigung nicht zugestellt: STEINERfood GmbH']]);
  expect(mails[0].text).toContain('inge.steiner@steinerfood.com');
  expect(await one(`select tell, told_at from zt_closed_orgs`)).toEqual({ tell: [], told_at: null });
});
