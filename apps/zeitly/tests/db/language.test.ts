import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addOrg, addUser, call, mails, openTestDb, request } from '../support/app';
import { createDb, type Db } from '@/db/client';
import { migrate } from '@/db/migrate';
import { PATCH as patchUser, POST as addPerson } from '@/app/api/admin/users/route';
import { POST as requestCode } from '@/app/api/auth/request/route';
import { POST as verifyCode } from '@/app/api/auth/verify/route';
import { PATCH as patchMe } from '@/app/api/me/route';
import { LANG_COOKIE, type Lang } from '@/i18n/core';
import { langOf } from '@/i18n/server';
import { runRetention } from '@/lib/maintenance';
import { env } from '@/lib/env';

let db: Db;
let org: string;
let chefin: string, aylin: string, petar: string;
const AYLIN = 'aylin@firma.at';
beforeAll(async () => {
  db = await openTestDb();
  org = await addOrg(db, 'firma');
  chefin = await addUser(db, org, 'chefin@firma.at');
  await db.query(`update zt_users set role = 'owner' where id = $1`, [chefin]);
  aylin = await addUser(db, org, AYLIN);
  petar = await addUser(db, org, 'petar@firma.at');
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  env.demo = false;
  env.resendApiKey = 'test-key';
  mails.length = 0;
  request.cookies.clear();
  await db.exec(`delete from zt_login_codes; delete from zt_sessions; delete from zt_audit_log; delete from zt_rate_limits; update zt_users set lang = null;`);
});

const saved = async (id: string) => (await db.query<{ lang: Lang | null }>(`select lang from zt_users where id = $1`, [id])).rows[0].lang;
const setLang = (id: string, lang: string | null) => db.query(`update zt_users set lang = $2 where id = $1`, [id, lang]);
const ask = async (opts: { email?: string; lang?: string; browser?: string } = {}) => (await call(requestCode, { json: { email: opts.email ?? AYLIN, lang: opts.lang }, browser: opts.browser }), mails[0]);
async function signIn(email = AYLIN, lang?: string) {
  const code = (await ask({ email })).text.match(/\b\d{6}\b/)![0];
  expect((await call(verifyCode, { json: { email, code, lang } })).status).toBe(200);
}

describe('own choice', () => {
  it('is saved for the person who is signed in, with a trace, and on the device', async () => {
    await signIn();
    expect((await call(patchMe, { method: 'PATCH', json: { lang: 'tr' } })).status).toBe(200);
    expect(await saved(aylin)).toBe('tr');
    expect(await saved(petar)).toBeNull();
    expect(request.cookies.get(LANG_COOKIE)).toBe('tr');
    const { rows } = await db.query<{ user_id: string; after: unknown }>(`select entity_id as user_id, after from zt_audit_log where action = 'user.language'`);
    expect(rows).toEqual([{ user_id: aylin, after: { lang: 'tr' } }]);
    // the same once more is no change
    await call(patchMe, { method: 'PATCH', json: { lang: 'tr' } });
    expect((await db.query(`select 1 from zt_audit_log where action = 'user.language'`)).rows).toHaveLength(1);
  });

  it('needs a sign-in, one of our languages, and never reaches somebody else', async () => {
    expect((await call(patchMe, { method: 'PATCH', json: { lang: 'tr' } })).status).toBe(401);
    await signIn();
    for (const lang of ['pl', '', null]) expect((await call(patchMe, { method: 'PATCH', json: { lang } })).status).toBe(400);
    await call(patchMe, { method: 'PATCH', json: { lang: 'hu', userId: petar, id: petar, role: 'owner' } });
    expect([await saved(aylin), await saved(petar)]).toEqual(['hu', null]);
    expect((await db.query<{ role: string }>(`select role from zt_users where id = $1`, [aylin])).rows[0].role).toBe('employee');
  });

  it('works after the trial as well', async () => {
    await signIn();
    await db.query(`update zt_orgs set trial_ends_at = now() - interval '1 day' where id = $1`, [org]);
    expect((await call(patchMe, { method: 'PATCH', json: { lang: 'ro' } })).status).toBe(200);
    await db.query(`update zt_orgs set trial_ends_at = null where id = $1`, [org]);
  });
});

describe('set by the office', () => {
  it('admins can set and clear it, employees cannot', async () => {
    await signIn('chefin@firma.at');
    expect((await call(patchUser, { method: 'PATCH', json: { id: aylin, lang: 'bks' } })).status).toBe(200);
    expect(await saved(aylin)).toBe('bks');
    expect((await call(patchUser, { method: 'PATCH', json: { id: aylin, name: 'Aylin Neu' } })).status).toBe(200);
    expect(await saved(aylin)).toBe('bks'); // left out means unchanged
    expect((await call(patchUser, { method: 'PATCH', json: { id: aylin, lang: 'xx' } })).status).toBe(400);
    expect((await call(patchUser, { method: 'PATCH', json: { id: aylin, lang: null } })).status).toBe(200);
    expect(await saved(aylin)).toBeNull();
    request.cookies.clear();
    await signIn();
    expect((await call(patchUser, { method: 'PATCH', json: { id: petar, lang: 'tr' } })).status).toBe(401); // the office only
    expect(await saved(petar)).toBeNull();
  });

  it('a new person can start with one', async () => {
    await signIn('chefin@firma.at');
    const { status } = await call(addPerson, { json: { email: 'ion@firma.at', name: 'Ion', role: 'employee', lang: 'ro', sendInvite: false, sendOnboarding: false, employment: { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2026-09-01' } } });
    expect(status).toBeLessThan(300);
    expect((await db.query<{ lang: string }>(`select lang from zt_users where email = 'ion@firma.at'`)).rows[0].lang).toBe('ro');
  });
});

describe('mail with the code', () => {
  it('is German without a choice', async () => {
    const m = await ask();
    expect(m.subject).toMatch(/^\d{6} – dein Anmeldecode$/);
    expect(m.html).toContain('lang="de"');
  });

  it('comes in the language of the person, whatever browser asks', async () => {
    await setLang(aylin, 'tr');
    const m = await ask({ browser: 'en-GB' });
    expect(m.subject).toMatch(/^\d{6} – giriş kodun$/);
    expect(m.text).toContain('dakika geçerli');
    expect(m.html).toContain('lang="tr"');
    expect(m.html).toContain('Merhaba');
  });

  it('the language chosen on the login page just now goes first', async () => {
    await setLang(aylin, 'tr');
    expect((await ask({ lang: 'hu' })).subject).toContain('belépési kódod');
    expect(await saved(aylin)).toBe('tr'); // anybody can ask for a code: only signing in saves it
  });

  it('otherwise the browser decides, if it is one of ours', async () => {
    expect((await ask({ browser: 'hr-HR,hr;q=0.9' })).subject).toContain('tvoj kod za prijavu');
    expect((await ask({ browser: 'pl-PL,fr;q=0.8' })).subject).toContain('dein Anmeldecode');
  });
});

describe('signing in', () => {
  it('keeps the choice made on the login page', async () => {
    await signIn(AYLIN, 'hu');
    expect(await saved(aylin)).toBe('hu');
    expect(request.cookies.get(LANG_COOKIE)).toBe('hu');
  });

  it('without any choice the app goes on in the language of the login page, and nothing is saved', async () => {
    const code = (await ask({ browser: 'tr-TR' })).text.match(/\b\d{6}\b/)![0];
    expect((await call(verifyCode, { json: { email: AYLIN, code }, browser: 'tr-TR' })).status).toBe(200);
    expect(request.cookies.get(LANG_COOKIE)).toBe('tr');
    expect(await saved(aylin)).toBeNull();
  });

  it('without a choice there leaves the setting alone and the device follows it', async () => {
    await setLang(aylin, 'ro');
    request.cookies.set(LANG_COOKIE, 'tr'); // of the colleague before
    await signIn();
    expect(await saved(aylin)).toBe('ro');
    expect(request.cookies.get(LANG_COOKIE)).toBe('ro');
  });
});

describe('which language counts', () => {
  it('person, then device, then browser, then German', () => {
    request.headers = new Headers({ 'accept-language': 'sr-RS' });
    request.cookies.set(LANG_COOKIE, 'tr');
    expect(langOf({ lang: 'hu' })).toBe('hu');
    expect(langOf({ lang: 'de' })).toBe('de');
    expect(langOf({ lang: null })).toBe('tr');
    request.cookies.set(LANG_COOKIE, 'nonsense');
    expect(langOf()).toBe('bks');
    expect(langOf({ lang: null })).toBe('de'); // signed in already: the app does not change by itself
    request.headers = new Headers();
    expect(langOf()).toBe('de');
  });
});

describe('column', () => {
  it('takes our languages only, and is added to a database with people in it', async () => {
    await expect(db.query(`update zt_users set lang = 'pl' where id = $1`, [aylin])).rejects.toThrow();
    const old = await createDb({ kind: 'pglite' });
    await migrate(old);
    await old.exec(`alter table zt_users drop column lang; delete from zt_migrations where name = '0022_language'; insert into zt_orgs (slug, name) values ('alt', 'Alt GmbH'); insert into zt_users (org_id, email, name) select id, 'alt@firma.at', 'Alt' from zt_orgs;`);
    expect(await migrate(old)).toEqual(['0022_language']);
    // what the version before writes, which knows nothing of the column
    await old.exec(`insert into zt_users (org_id, email, name) select id, 'neu@firma.at', 'Neu' from zt_orgs; update zt_users set name = 'Alt 2' where email = 'alt@firma.at';`);
    expect((await old.query<{ lang: string | null }>(`select lang from zt_users`)).rows).toEqual([{ lang: null }, { lang: null }]);
    await old.close();
  });

  it('is emptied when a person is made anonymous', async () => {
    const gone = await addUser(db, org, 'gone@firma.at', { active: false, employment: { startDate: '2010-01-01', endDate: '2010-12-31' } });
    await setLang(gone, 'hu');
    expect((await runRetention(db, org, { id: chefin, email: 'chefin@firma.at', ip: null })).anonymized).toBe(1);
    expect(await saved(gone)).toBeNull();
  });
});
