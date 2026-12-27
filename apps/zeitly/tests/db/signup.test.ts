import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addOrg, addUser, call, count, mails, openTestDb, request, signIn } from '../support/app';
import type { Db } from '@/db/client';
import { POST as signup } from '@/app/api/signup/route';
import { POST as verify } from '@/app/api/signup/verify/route';
import { GET as listOrgs, POST as changeOrg } from '@/app/api/internal/orgs/route';
import { PATCH as changeUser, POST as createUser } from '@/app/api/admin/users/route';
import { POST as retention } from '@/app/api/admin/retention/route';
import { PATCH as saveOrg } from '@/app/api/admin/org/route';
import { GET as health } from '@/app/api/health/route';
import { POST as onboarding } from '@/app/api/admin/onboarding/route';
import { POST as inviteRoute } from '@/app/api/admin/users/invite/route';
import { POST as entries, GET as readEntries } from '@/app/api/entries/route';
import { POST as timer } from '@/app/api/timer/route';
import { POST as sendExport } from '@/app/api/export/send/route';
import { env, signupOpen } from '@/lib/env';
import { runHousekeeping } from '@/lib/maintenance';
import { adviserLink, adviserOf, dropAdviserLinks } from '@/lib/adviser';
import { PATCH as renameLink } from '@/app/api/firms/link/route';
import { POST as decline } from '@/app/api/firms/decline/route';
import { slugOf } from '@/lib/signup';
import { orgRules } from '@/lib/org';
import { trialEnd } from '@/lib/trial';
import { toISODate } from '@/domain/time';
import { fmtDate } from '@/lib/format';

let db: Db;
const VISITOR = '81.10.2.2';
const form = { company: 'Bäckerei Öhlinger & Söhne', name: 'Anna Öhlinger', email: 'anna@oehlinger.at', weeklyMinutes: 2310, accepted: true };
const open = () => Object.assign(env, { signup: true, demo: false, resendApiKey: 'test-key', signupTermsUrl: 'https://x.at/agb', signupDpaUrl: 'https://x.at/avv', signupTermsVersion: '2027-01' });

beforeAll(async () => {
  db = await openTestDb();
  process.env.OPERATOR_SECRET = 'op-test';
});
afterAll(async () => {
  delete process.env.OPERATOR_SECRET;
  await db.close();
});
beforeEach(async () => {
  open();
  mails.length = 0;
  request.cookies.clear();
  await db.exec(`delete from zt_signups; delete from zt_rate_limits; delete from zt_mail_log; delete from zt_adviser_links; delete from zt_orgs;`);
});

const ask = (more: object = {}, xff = VISITOR) => call(signup, { json: { ...form, ...more }, xff });
const mailed = () => mails.find((m) => m.template === 'signup_code')!.text.match(/\b\d{6}\b/)![0];
const enter = (id: string, code: string, xff = VISITOR) => call(verify, { json: { id, code }, xff });
const other = (code: string, i = 1) => String((Number(code) + i) % 1_000_000).padStart(6, '0');
async function register(more: object = {}) {
  const { body } = await ask(more);
  expect((await enter(body.id, mailed())).status).toBe(200);
  const { rows } = await db.query<any>(`select * from zt_orgs order by created_at desc limit 1`);
  const { rows: users } = await db.query<any>(`select * from zt_users where org_id = $1`, [rows[0].id]);
  return { org: rows[0], owner: users[0] };
}
const endTrial = (id: string) => db.query(`update zt_orgs set trial_ends_at = now() - interval '1 hour' where id = $1`, [id]);

describe('registration', () => {
  it('stays closed until it is switched on and the documents are named', async () => {
    for (const closed of [{ signup: false }, { signupTermsUrl: '' }, { signupDpaUrl: '' }, { signupTermsVersion: '' }]) {
      Object.assign(env, closed);
      expect(signupOpen()).toBe(false);
      expect((await ask()).status).toBe(404);
      expect((await enter('00000000-0000-4000-8000-000000000000', '123456')).status).toBe(404);
      open();
    }
    expect(await count(db, 'zt_signups')).toBe(0);
  });

  it('lets a trial reach over the first closing of a month, whatever the day of the signup', async () => {
    const end = async (day: string) => (await db.query<{ d: string }>(`select to_char(${trialEnd(`'${day} 09:00+01'::timestamptz`)} at time zone 'Europe/Vienna', 'YYYY-MM-DD HH24:MI') as d`)).rows[0].d;
    expect(await end('2026-12-01')).toBe('2027-01-10 23:59');
    expect(await end('2027-01-31')).toBe('2027-03-10 23:59');
    expect(await end('2027-02-11')).toBe('2027-03-13 09:00');
    expect(await end('2027-03-10')).toBe('2027-04-10 23:59');
  });

  it('creates company, owner and session with the code from the mail', async () => {
    const { body } = await ask();
    expect(body).toEqual({ id: expect.any(String) });
    expect(await count(db, 'zt_orgs')).toBe(0);
    const res = await enter(body.id, mailed());
    expect([res.status, res.body]).toEqual([200, { ok: true, redirect: '/admin' }]);
    expect(request.cookies.get('zt_session')).toBeTruthy();
    const { rows: [org] } = await db.query<any>(`select * from zt_orgs`);
    expect(org).toMatchObject({ slug: 'baeckerei-oehlinger-soehne', name: form.company, plan: 'trial', terms_version: '2027-01', terms_accepted_by: form.email, settings: { normalWeeklyMinutes: 2310, ai: false } });
    expect(new Date(org.trial_ends_at).getTime() - Date.now()).toBeGreaterThan(30 * 86_400_000 - 60_000);
    expect(mails.find((m) => m.template === 'signup_welcome')!.text).toContain(`bis ${fmtDate(toISODate(new Date(org.trial_ends_at), 'Europe/Vienna'))} kostenlos`);
    const { rows: users } = await db.query<any>(`select * from zt_users`);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ org_id: org.id, role: 'owner', email: form.email, name: form.name, employment: { recordsTime: false } });
    expect(mails.map((m) => [m.template, m.to]).sort()).toEqual([['signup_code', form.email], ['signup_notice', env.operatorEmail], ['signup_welcome', form.email]]);
    expect(mails.find((m) => m.template === 'signup_welcome')!.text).toContain('/login?org=baeckerei-oehlinger-soehne');
  });

  it('a missing document keeps the registration closed and the app running', async () => {
    Object.assign(env, { signupTermsVersion: '', sessionSecret: 'x'.repeat(40), appUrl: 'https://fairhours.example' });
    vi.stubEnv('NODE_ENV', 'production');
    const res = await call(health, { method: 'GET' });
    vi.unstubAllEnvs();
    expect(res.body.problems).toEqual([]);
    expect([res.status, res.body.warnings.join()]).toEqual([200, expect.stringContaining('SIGNUP_TERMS_VERSION')]);
  });

  it('with 38.5 hours a week a day of eight hours has no overtime yet', async () => {
    const { org } = await register();
    expect(orgRules(org)).toMatchObject({ overtimeThresholdDailyMinutes: 480, normalWeeklyMinutes: 2310 });
  });

  it('a team that works at weekends starts with the matching rules', async () => {
    const { body } = await ask({ weekend: true });
    await enter(body.id, mailed());
    const { rows: [org] } = await db.query<any>(`select * from zt_orgs`);
    expect(orgRules(org)).toMatchObject({ weekendWork: true, defaultByRoster: true });
  });

  it('the mail with the code repeats nothing the visitor typed', async () => {
    await ask({ company: 'Gewinnspiel GmbH', name: 'Jetzt Klicken' });
    expect(JSON.stringify(mails)).not.toMatch(/Gewinnspiel|Klicken/);
  });

  it('answers the same for an address that already has an account', async () => {
    const a = await ask();
    const org = await addOrg(db, 'firma');
    await addUser(db, org, 'da@firma.at');
    const b = await ask({ email: 'da@firma.at' });
    expect([b.status, Object.keys(b.body)]).toEqual([a.status, Object.keys(a.body)]);
  });

  it('a double click creates one company', async () => {
    const { body } = await ask();
    const code = mailed();
    const res = await Promise.all([enter(body.id, code), enter(body.id, code), enter(body.id, code)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect([await count(db, 'zt_orgs'), await count(db, 'zt_users'), await count(db, 'zt_sessions')]).toEqual([1, 1, 1]);
  });

  it('checks five codes at most, also in parallel, and no expired one', async () => {
    const { body } = await ask();
    const code = mailed();
    const res = await Promise.all(Array.from({ length: 12 }, (_, i) => enter(body.id, other(code, i + 1))));
    expect(res.filter((r) => r.status === 400)).toHaveLength(5);
    expect((await enter(body.id, code)).status).toBe(410);
    mails.length = 0;
    const late = await ask();
    await db.query(`update zt_signups set expires_at = now() - interval '1 minute'`);
    expect((await enter(late.body.id, mailed())).status).toBe(410);
    expect(await count(db, 'zt_orgs')).toBe(0);
  });

  it('one company on trial per address', async () => {
    const a = await ask();
    const code = mailed();
    mails.length = 0;
    const b = await ask({ company: 'Zweite GmbH' });
    const res = await Promise.all([enter(a.body.id, code), enter(b.body.id, mailed())]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await count(db, 'zt_orgs')).toBe(1);
    mails.length = 0;
    const plus = await ask({ email: 'anna+2@oehlinger.at' });
    expect((await enter(plus.body.id, mailed())).status).toBe(409); // the same mailbox
  });

  it('a code belongs to its own request', async () => {
    const a = await ask();
    const code = mailed();
    const b = await ask({ email: 'b@oehlinger.at' });
    if (code !== mailed()) expect((await enter(b.body.id, code)).status).toBe(400);
    expect((await enter(a.body.id, code)).status).toBe(200);
  });

  it('limits requests per address and per connection', async () => {
    for (let i = 0; i < 5; i++) expect((await ask({}, `81.10.3.${i}`)).status).toBe(200);
    expect((await ask({}, '81.10.3.9')).status).toBe(429);
    await db.exec(`delete from zt_rate_limits`);
    for (let i = 0; i < 10; i++) expect((await ask({ email: `p${i}@firma.at` })).status).toBe(200);
    expect((await ask({ email: 'p10@firma.at' })).status).toBe(429);
    // the next hours: twenty a day from one connection, so a few of them cannot close the registration for all
    const hour = () => db.query(`delete from zt_rate_limits where key like 'signup:ip:%'`);
    await hour();
    for (let i = 10; i < 20; i++) expect((await ask({ email: `p${i}@firma.at` })).status).toBe(200);
    await hour();
    expect((await ask({ email: 'p20@firma.at' })).status).toBe(429);
  });

  it('refuses links in names, missing consent and odd hours', async () => {
    for (const bad of [{ company: 'http://x.at' }, { company: 'Paket: post-at.example/zoll' }, { name: 'www.x.at' }, { name: ' ' }, { accepted: false }, { weeklyMinutes: 0 }, { email: 'x' }]) expect((await ask(bad)).status, JSON.stringify(bad)).toBe(400);
    const { org } = await register({ company: 'Zeile\r\nzwei' });
    expect(org.name).toBe('Zeile zwei');
  });

  it('gives companies of the same name different short names', async () => {
    const slugs: string[] = [];
    for (let i = 0; i < 3; i++) {
      mails.length = 0;
      slugs.push((await register({ email: `n${i}@firma.at`, company: 'Holzer GmbH' })).org.slug);
    }
    expect(slugs).toEqual(['holzer-gmbh', 'holzer-gmbh-2', 'holzer-gmbh-3']);
    expect([slugOf('Şahin Bau'), slugOf('漢字'), slugOf('--')]).toEqual(['sahin-bau', 'firma', 'firma']);
    mails.length = 0;
    expect((await register({ email: 'r@firma.at', company: 'Admin' })).org.slug).toBe('admin-2');
  });

  it('requests are deleted after seven days', async () => {
    await ask();
    await db.query(`insert into zt_mail_log (to_email, subject, template, status, created_at) values ('a@b.at','x','signup_code','sent', now() - interval '8 days'), ('a@b.at','x','invite','sent', now() - interval '8 days')`);
    await db.query(`update zt_signups set created_at = now() - interval '8 days'`);
    expect((await runHousekeeping(db)).signups).toBe(1);
    expect(await count(db, 'zt_mail_log')).toBe(1);
  });
});

describe('trial', () => {
  const start = { action: 'start', type: 'work' };
  it('after the end reading, export and ending a clock go on, everything else is locked', async () => {
    const { org } = await register();
    await db.query(`update zt_orgs set payroll_email = 'lohn@oehlinger.at' where id = $1`, [org.id]);
    const max = await addUser(db, org.id, 'max@oehlinger.at', { employment: { weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], startDate: '2026-01-01' } });
    const token = request.cookies.get('zt_session')!;
    await signIn(db, max);
    expect((await call(timer, { json: start })).status).toBe(200);
    await endTrial(org.id);
    const refused = await call(entries, { json: { date: '2026-12-01', durationMinutes: 60 } });
    expect([refused.status, refused.body.details]).toEqual([402, { code: 'trial_over' }]);
    expect((await call(readEntries, { method: 'GET', url: 'http://t/?from=2026-12-01&to=2026-12-31' })).status).toBe(200);
    expect((await call(timer, { json: { action: 'stop' } })).status).toBe(200);
    expect((await call(timer, { json: start })).status).toBe(402);
    // tapped without a connection while the trial was still running
    expect((await call(timer, { json: { ...start, at: new Date(Date.now() - 2 * 3600_000).toISOString(), clientId: '11111111-1111-4111-8111-111111111111' } })).body.running).toBe(true);
    expect((await call(timer, { json: { action: 'stop' } })).status).toBe(200);
    // not with a time from long ago
    await db.query(`update zt_orgs set trial_ends_at = now() - interval '60 days' where id = $1`, [org.id]);
    expect((await call(timer, { json: { ...start, at: new Date(Date.now() - 90 * 86_400_000).toISOString() } })).status).toBe(402);
    request.cookies.set('zt_session', token);
    // somebody who leaves loses access, nothing else about them changes; and old data can be deleted
    expect((await call(changeUser, { method: 'PATCH', json: { id: max, name: 'Neu' } })).status).toBe(402);
    expect((await call(changeUser, { method: 'PATCH', json: { id: max, name: 'Neu', active: false } })).body.user).toMatchObject({ active: false, name: 'Test Person' });
    expect(await count(db, `zt_sessions where user_id = $1`, [max])).toBe(0);
    expect((await call(changeUser, { method: 'PATCH', json: { id: max, active: true } })).status).toBe(402);
    expect((await call(retention, {})).status).toBe(200);
    expect((await call(sendExport, { json: { year: 2026, month: 12 } })).status).toBe(200);
  });

  it('companies without an end date have no limit', async () => {
    const org = await addOrg(db, 'alt');
    const boss = await addUser(db, org, 'chef@alt.at', { role: 'owner' });
    await db.query(`insert into zt_users (org_id, email, name) select $1, 'n' || g || '@alt.at', 'N' || g from generate_series(1, 60) g`, [org]);
    await signIn(db, boss);
    expect((await call(createUser, { json: person('neu@alt.at') })).status).toBeLessThan(300);
  });

  const person = (email: string) => ({ email, name: 'Neu Hier', role: 'employee', employment: { weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2026-12-01' }, sendInvite: false, sendOnboarding: false });
  it('the company name carries no web address, also when it is changed later', async () => {
    const { org } = await register();
    const rename = (name: string) => call(saveOrg, { method: 'PATCH', json: { name } });
    expect((await rename('Paket wartet: post-at.example/zoll')).status).toBe(400);
    expect((await rename('Öhlinger Brot GmbH')).status).toBe(200);
    await db.query(`update zt_orgs set trial_ends_at = null where id = $1`, [org.id]);
    expect((await rename('oehlinger.at/shop')).status).toBe(200);
  });

  it('no questionnaire for ID documents, a login invitation instead', async () => {
    const { org } = await register();
    mails.length = 0;
    const r = await call(createUser, { json: { ...person('a@o.at'), sendInvite: true, sendOnboarding: true } });
    expect([r.status, mails.map((m) => m.template)]).toEqual([201, ['invite']]);
    expect((await call(onboarding, { json: { userId: r.body.user.id, action: 'invite' } })).status).toBe(403);
    expect(await count(db, `zt_onboarding where org_id = $1`, [org.id])).toBe(0);
  });
  it('up to 50 people, also when several are added at once', async () => {
    const { org } = await register();
    await db.query(`insert into zt_users (org_id, email, name) select $1, 'n' || g || '@o.at', 'N' || g from generate_series(1, 48) g`, [org.id]);
    expect((await call(createUser, { json: person('a50@o.at') })).status).toBeLessThan(300);
    await db.query(`delete from zt_users where email = 'a50@o.at'`);
    const many = await Promise.all(['b1@o.at', 'b2@o.at', 'b3@o.at'].map((e) => call(createUser, { json: person(e) })));
    expect(many.map((r) => r.status).sort()).toEqual([201, 403, 403]);
    expect(many.find((r) => r.status === 403)!.body.error).toContain('bis zu 50 Personen');
    // whoever does the wages takes no place, until they become one of the people
    expect((await call(createUser, { json: { ...person('lohn@o.at'), role: 'payroll' } })).status).toBeLessThan(300);
    const { rows } = await db.query<{ id: string }>(`select id from zt_users where email = 'lohn@o.at'`);
    expect((await call(changeUser, { method: 'PATCH', json: { id: rows[0].id, role: 'employee' } })).status).toBe(403);
    expect((await call(changeUser, { method: 'PATCH', json: { id: rows[0].id, active: false } })).status).toBe(200);
    expect((await call(changeUser, { method: 'PATCH', json: { id: rows[0].id, active: true } })).status).toBe(200);
  });
});

describe('invitations', () => {
  const invite = (json: object = {}) => call(inviteRoute, { json });
  it('reach everybody once, and again only on request', async () => {
    const { org, owner } = await register();
    const a = await addUser(db, org.id, 'a@o.at', { name: 'Anna' });
    await addUser(db, org.id, 'b@o.at', { name: 'Ben' });
    await addUser(db, org.id, 'c@o.at', { name: 'Weg', active: false });
    const foreign = await addUser(db, await addOrg(db, 'fremd'), 'x@fremd.at');
    mails.length = 0;
    const both = await Promise.all([invite(), invite()]);
    expect(both.reduce((n, r) => n + r.body.invited, 0)).toBe(2);
    expect(mails.map((m) => m.to).sort()).toEqual(['a@o.at', 'b@o.at']);
    for (let i = 0; i < 3; i++) expect((await invite({ userId: a })).body.invited).toBe(1);
    expect((await invite({ userId: a })).status).toBe(429);
    expect((await invite({ userId: foreign })).status).toBe(404);
    expect((await invite({ userId: owner.id })).status).toBe(409); // signed in already
    expect(mails).toHaveLength(5);
  });
});

describe('operator', () => {
  const op = (json: object) => call(changeOrg, { json, auth: 'Bearer op-test' });
  it('lists, extends and activates only with the secret', async () => {
    const { org } = await register();
    expect((await call(listOrgs, { method: 'GET' })).status).toBe(401);
    expect((await call(changeOrg, { json: { action: 'activate', slug: org.slug }, auth: 'Bearer x' })).status).toBe(401);
    const list = await call(listOrgs, { method: 'GET', auth: 'Bearer op-test' });
    expect(list.body.orgs).toEqual([expect.objectContaining({ slug: org.slug, plan: 'trial', people: 1 })]);
    await endTrial(org.id);
    const longer = await op({ action: 'extend', slug: org.slug, days: 14 });
    expect(Math.round((new Date(longer.body.trialEndsAt).getTime() - Date.now()) / 86_400_000)).toBe(14);
    expect((await op({ action: 'activate', slug: org.slug })).body).toMatchObject({ plan: 'active', trialEndsAt: null });
    expect((await db.query<any>(`select settings from zt_orgs where id = $1`, [org.id])).rows[0].settings).toEqual({ normalWeeklyMinutes: 2310, places: { list: ['site:Betrieb', 'remote', 'field'], standard: 'site:Betrieb', former: [] }, overtimeAccount: expect.objectContaining({ overtime: 'pay', extra: 'time' }), holidayPayFrom: expect.stringMatching(/-01$/) }); // AI helpers as for everybody else
    expect((await op({ action: 'extend', slug: org.slug, days: 14 })).status).toBe(404); // a paying company never gets an end date by accident
  });
});

describe('through the link of whoever does the wages', () => {
  const LINA = 'lina@lohnbuero.at';
  /** Lina does the wages of two companies and is signed in at the second one. */
  async function lina(role: 'payroll' | 'employee' | 'owner' = 'payroll') {
    const first = await addUser(db, await addOrg(db, 'eins'), LINA, { role, name: 'Lina Lohn' });
    const second = await addUser(db, await addOrg(db, 'zwei'), LINA, { role, name: 'L. Lohn' });
    await db.query(`update zt_users set last_login_at = now()`);
    await db.query(`update zt_users set created_at = now() - interval '1 year' where id = $1`, [first]);
    const session = async (id: string, confirmedEmail: string | null = LINA) => {
      const { rows: [user] } = await db.query<any>(`select * from zt_users where id = $1`, [id]);
      const { rows: [org] } = await db.query<any>(`select * from zt_orgs where id = $1`, [user.org_id]);
      return { user, org, sessionId: 's', confirmedEmail } as never;
    };
    return { first, second, session };
  }
  const tokenIn = (l: { link: string } | null) => new URL(l!.link).searchParams.get('lohn')!;

  it('gives them the account for payroll when the company says so, and tells both', async () => {
    const { first, second, session } = await lina();
    const mine = await adviserLink(db, await session(second));
    expect(mine).toMatchObject({ name: 'L. Lohn', email: LINA });
    expect(await adviserLink(db, await session(first))).toEqual(mine); // one link, wherever they are signed in
    const { org } = await register({ adviser: tokenIn(mine) });
    expect(org.payroll_email).toBe(LINA);
    const { rows } = await db.query<any>(`select name, email, role, employment, invited_at from zt_users where org_id = $1 and role <> 'owner'`, [org.id]);
    expect(rows).toEqual([{ name: 'L. Lohn', email: LINA, role: 'payroll', employment: expect.objectContaining({ recordsTime: false }), invited_at: expect.anything() }]);
    expect(mails.filter((m) => m.to === LINA).map((m) => m.subject)).toEqual([`Zugang zu den Lohndaten von ${form.company}`]);
    expect(mails.find((m) => m.template === 'signup_welcome')!.text).toContain(`L. Lohn (${LINA}) hat Zugang für die Lohnverrechnung.`);
    expect(mails.find((m) => m.template === 'signup_notice')!.text).toContain(`Eingeladen von: L. Lohn, ${LINA}`);
    expect((await db.query(`select 1 from zt_audit_log where org_id = $1 and action = 'user.create'`, [org.id])).rows).toHaveLength(1);
  });

  it('is only for a confirmed mailbox and for people who see payroll', async () => {
    const { first, session } = await lina();
    expect(await adviserLink(db, await session(first, null))).toBeNull();
    env.signup = false;
    expect(await adviserLink(db, await session(first))).toBeNull();
    env.signup = true;
    await db.query(`update zt_users set role = 'manager'`);
    expect(await adviserLink(db, await session(first))).toBeNull();
  });

  it('belongs to the mailbox: no single company can end it or change the name in it', async () => {
    const { first, second, session } = await lina();
    const token = tokenIn(await adviserLink(db, await session(first)));
    for (const wrong of [token.slice(0, -1), token + 'x', 'x']) expect((await ask({ adviser: wrong })).status).toBe(409);
    await db.query(`update zt_users set active = false, name = 'Bitte 0900 123 anrufen' where id = $1`, [first]);
    expect(await adviserOf(db, token)).toMatchObject({ name: 'Lina Lohn', email: LINA });
    await dropAdviserLinks(db);
    expect((await ask({ adviser: token })).status).toBe(200);
    // gone everywhere while the code was on its way: the company is there without the account, and is told so
    const { body } = await ask({ adviser: token });
    await db.query(`update zt_users set role = 'employee' where id = $1`, [second]);
    const done = [];
    for (const m of mails.filter((x) => x.template === 'signup_code')) done.push((await enter(body.id, m.text.match(/\b\d{6}\b/)![0])).status);
    expect(done).toContain(200);
    const { rows } = await db.query<any>(`select u.role from zt_users u join zt_orgs o on o.id = u.org_id where o.plan = 'trial'`);
    expect(rows).toEqual([{ role: 'owner' }]);
    expect(mails.find((m) => m.template === 'signup_welcome')!.text).toContain('Der Zugang für die Lohnverrechnung ließ sich nicht anlegen');
    await dropAdviserLinks(db);
    expect((await db.query(`select 1 from zt_adviser_links`)).rows).toEqual([]);
  });

  it('carries the name its owner wants, but no address of a page', async () => {
    const { first, session } = await lina();
    await signIn(db, first);
    const patch = (name: string) => call(renameLink, { method: 'PATCH', json: { name } });
    expect((await patch('Lohnbüro Lina')).status).toBe(404); // there is no link yet
    const mine = await adviserLink(db, await session(first));
    for (const bad of ['', 'x', 'Lina https://boese.example/login', 'www.boese.example']) expect((await patch(bad)).status, bad).toBe(400);
    expect((await patch('  Lohnbüro\n Lina ')).body).toEqual({ name: 'Lohnbüro Lina' });
    expect(await adviserLink(db, await session(first))).toEqual({ ...mine, name: 'Lohnbüro Lina' });
  });

  it('a company nobody knows is taken off the list, one that was opened is not', async () => {
    const { first, session } = await lina();
    const { org } = await register({ adviser: tokenIn(await adviserLink(db, await session(first))) });
    const { rows: [there] } = await db.query<{ id: string }>(`select id from zt_users where org_id = $1 and role = 'payroll'`, [org.id]);
    const { rows: [owner] } = await db.query<{ id: string }>(`select id from zt_users where org_id = $1 and role = 'owner'`, [org.id]);
    await signIn(db, first);
    const no = (account: string) => call(decline, { json: { account } });
    expect((await no(owner.id)).status).toBe(404);
    expect((await no(first)).status).toBe(409);
    expect((await no(there.id)).status).toBe(200);
    expect((await no(there.id)).status).toBe(404);
    const { rows } = await db.query<any>(`select u.active, o.payroll_email from zt_users u join zt_orgs o on o.id = u.org_id where u.id = $1`, [there.id]);
    expect(rows).toEqual([{ active: false, payroll_email: null }]);
    expect((await db.query(`select 1 from zt_audit_log where org_id = $1 and action = 'user.decline'`, [org.id])).rows).toHaveLength(1);
  });

  it('adds nobody twice when they register themselves, and nobody at all when far too many come', async () => {
    const { first, session } = await lina('owner');
    const token = tokenIn(await adviserLink(db, await session(first)));
    const { org } = await register({ adviser: token, email: 'lina+test@lohnbuero.at' });
    expect((await db.query(`select 1 from zt_users where org_id = $1`, [org.id])).rows).toHaveLength(1);
    expect(mails.find((m) => m.template === 'signup_welcome')!.text).not.toContain('Zugang für die Lohnverrechnung');
    await db.query(`insert into zt_rate_limits (key, count, resets_at) values ($1, 40, now() + interval '1 day') on conflict (key) do update set count = 40`, [`signup:adviser:${token}`]);
    mails.length = 0;
    const next = await register({ adviser: token });
    expect((await db.query(`select 1 from zt_users where org_id = $1`, [next.org.id])).rows).toHaveLength(1);
    expect(mails.filter((m) => m.to === LINA)).toEqual([]);
  });
});
