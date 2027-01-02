/** People without an e-mail address enter it themselves, with a link the company sends them. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { addOrg, addUser, call, count, mails, openTestDb, request, signIn } from '../support/app';
import type { Db } from '@/db/client';
import { POST as linkApi } from '@/app/api/admin/users/link/route';
import { DELETE as deleteUser, PATCH as patchUser } from '@/app/api/admin/users/route';
import { POST as look } from '@/app/api/auth/join/route';
import { POST as requestCode } from '@/app/api/auth/request/route';
import { POST as verifyCode } from '@/app/api/auth/verify/route';
import { env } from '@/lib/env';
import { runHousekeeping } from '@/lib/maintenance';

vi.setConfig({ testTimeout: 30_000 });
const EMP = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], startDate: '2026-01-01' };
const MINE = 'lukas@gmail.example';
let db: Db;
let org: string;
let boss: string;
let lukas: string;

const nameless = async (name: string, more: object = {}) => {
  const id = await addUser(db, org, `${name}@x.at`, { name, employment: EMP, ...more });
  await db.query(`update zt_users set email = null where id = $1`, [id]);
  return id;
};
const link = async (userId = lukas, as = boss) => {
  await signIn(db, as);
  return call(linkApi, { json: { userId } });
};
const tokenOf = (r: { body: { link: string } }) => r.body.link.split('#')[1];
const fresh = async () => tokenOf(await link());
const ask = (join: string, email = MINE) => (request.cookies.clear(), call(requestCode, { json: { email, join, lang: 'de' }, xff: '81.10.1.1' }));
const code = (email = MINE) => mails.find((m) => m.to === email && m.template === 'login_code')!.text.match(/\b\d{6}\b/)![0];
const enter = (join: string | undefined, c: string, email = MINE) => call(verifyCode, { json: { email, code: c, join }, xff: '81.10.1.1' });
const emailOf = async (id: string) => (await db.query<{ email: string | null }>(`select email from zt_users where id = $1`, [id])).rows[0].email;

beforeAll(async () => {
  db = await openTestDb();
});
afterAll(() => db.close());
beforeEach(async () => {
  env.demo = false;
  env.resendApiKey = 'test-key';
  await db.exec(`delete from zt_orgs; delete from zt_login_codes; delete from zt_rate_limits; delete from zt_audit_log`);
  org = await addOrg(db, 'brot');
  boss = await addUser(db, org, 'chefin@brot.at', { name: 'Hanna Brot', role: 'owner', employment: EMP });
  lukas = await nameless('Lukas');
  mails.length = 0;
});

it('the person enters an address, confirms it and is signed in; the link is used up', async () => {
  const made = await link();
  expect(made.status).toBe(200);
  expect(made.body.text).toContain('Hallo Lukas,\nFirma brot erfasst');
  expect(made.body.text).toContain(made.body.link);
  const token = tokenOf(made);
  expect((await call(look, { json: { join: token } })).body).toEqual({ name: 'Lukas', firm: 'Firma brot' });
  expect((await ask(token, ' Lukas@Gmail.example '.trim())).status).toBe(200);
  expect(await emailOf(lukas)).toBeNull(); // not before it is confirmed
  expect((await enter(token, '000000')).status).toBe(401);
  const done = await enter(token, code());
  expect(done).toMatchObject({ status: 200, body: { ok: true, redirect: '/app' } });
  expect(await emailOf(lukas)).toBe(MINE);
  expect(await count(db, `zt_sessions where user_id = $1 and email = $2`, [lukas, MINE])).toBe(1);
  expect(await count(db, 'zt_join_links')).toBe(0);
  expect((await db.query<{ action: string }>(`select action from zt_audit_log where entity_id = $1 order by id`, [lukas])).rows.map((r) => r.action).filter((a) => a !== 'login.failed')).toEqual(['user.join_link', 'user.join', 'login']);
  expect((await call(look, { json: { join: token } })).status).toBe(410);
  // from now on without the link
  mails.length = 0;
  request.cookies.clear();
  await call(requestCode, { json: { email: MINE }, xff: '81.10.1.1' });
  expect((await enter(undefined, code())).status).toBe(200);
});

it('the message is in the language of the person', async () => {
  await db.query(`update zt_users set lang = 'tr' where id = $1`, [lukas]);
  expect((await link()).body.text).toContain('Bağlantı yalnızca sana özeldir ve 14 gün geçerlidir.');
});

it('without a valid link nobody gets a code for an unknown address', async () => {
  const old = await fresh();
  const token = await fresh(); // replaces the first
  expect((await ask(old)).status).toBe(410);
  expect((await ask('x')).status).toBe(410);
  await db.query(`update zt_join_links set expires_at = now() - interval '1 minute'`);
  expect((await ask(token)).status).toBe(410);
  expect(mails).toHaveLength(0);
  await runHousekeeping(db);
  expect(await count(db, 'zt_join_links')).toBe(0);
});

it('ends when the person leaves or the company enters an address itself', async () => {
  let token = await fresh();
  await ask(token);
  await signIn(db, boss);
  expect((await call(patchUser, { method: 'PATCH', json: { id: lukas, phone: '0664 1234567' } })).status).toBe(200);
  expect((await call(look, { json: { join: token } })).status).toBe(200); // another change leaves it alone
  await signIn(db, boss);
  expect((await call(patchUser, { method: 'PATCH', json: { id: lukas, active: false } })).status).toBe(200);
  expect((await enter(token, code())).status).toBe(410);
  expect(await count(db, 'zt_join_links')).toBe(0);
  await db.query(`update zt_users set active = true where id = $1`, [lukas]);
  token = await fresh();
  await db.query(`update zt_users set email = 'lukas@brot.at' where id = $1`, [lukas]);
  expect((await call(look, { json: { join: token } })).status).toBe(410);
  expect((await link()).status).toBe(409);
});

it('an address belongs to one person in a company; the link stays for another one', async () => {
  const token = await fresh();
  await ask(token, 'chefin@brot.at');
  // a right code is no wrong try, however often
  for (let i = 0; i < 6; i++) expect((await enter(token, code('chefin@brot.at'), 'chefin@brot.at')).status).toBe(409);
  expect(await emailOf(lukas)).toBeNull();
  await ask(token);
  expect((await enter(token, code())).status).toBe(200);
});

it('the same address works in two companies', async () => {
  const other = await addOrg(db, 'cafe');
  await addUser(db, other, MINE, { name: 'Lukas', employment: EMP });
  const token = await fresh();
  request.cookies.clear();
  await call(requestCode, { json: { email: MINE }, xff: '81.10.1.1' });
  const before = mails.shift()!.text.match(/\b\d{6}\b/)![0];
  await db.query(`update zt_login_codes set created_at = now() - interval '5 minutes'`);
  await ask(token);
  // the mail names neither the other company nor the name there
  expect(mails[0].text).toContain('Dein Anmeldecode für Fairhours');
  expect(mails[0].html).not.toContain('Lukas');
  expect((await enter(token, code())).status).toBe(200);
  expect(await count(db, `zt_users where email = $1`, [MINE])).toBe(2);
  expect((await enter(undefined, before)).status).toBe(401); // older codes have ended
});

it('two entries at the same time use it once', async () => {
  const token = await fresh();
  await ask(token);
  const c = code();
  const both = await Promise.all([enter(token, c), enter(token, c)]);
  expect(both.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
  expect(await count(db, `zt_sessions where user_id = $1`, [lukas])).toBe(1);
});

it('only admins make links, only for their own people', async () => {
  const manager = await addUser(db, org, 'mia@brot.at', { name: 'Mia', role: 'manager', employment: EMP });
  expect((await link(lukas, manager)).status).toBe(401);
  const stranger = await addUser(db, await addOrg(db, 'fremd'), 'chef@fremd.at', { role: 'owner', employment: EMP });
  expect((await link(lukas, stranger)).status).toBe(404);
  expect(await count(db, 'zt_join_links')).toBe(0);
});

it('a link brings about a few codes a day, whatever address is entered', async () => {
  const token = await fresh();
  const got = [];
  for (let i = 0; i < 12; i++) got.push((await ask(token, `wer${i}@x.example`)).status);
  expect(got).toEqual([...Array(10).fill(200), 429, 429]);
  expect((await ask(await fresh(), 'wer@x.example')).status).toBe(429); // a new link for the same person changes nothing
  expect(mails).toHaveLength(10);
});

it('says when the address belongs to an account that was switched off', async () => {
  const old = await addUser(db, org, MINE, { name: 'Lukas', employment: EMP });
  await db.query(`update zt_users set active = false where id = $1`, [old]);
  const token = await fresh();
  await ask(token);
  expect((await enter(token, code())).body.error).toContain('ein abgeschaltetes Konto');
});

it('somebody who only got a link can still be removed', async () => {
  await fresh();
  await signIn(db, boss);
  const r = await call(deleteUser, { method: 'DELETE', json: { ids: [lukas] } });
  expect(r).toMatchObject({ status: 200, body: { kept: [] } });
  expect(await count(db, 'zt_users where id = $1', [lukas])).toBe(0);
});
