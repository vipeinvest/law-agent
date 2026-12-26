import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addOrg, addUser, call, count, mails, openTestDb, request, signIn } from '../support/app';
import type { Db } from '@/db/client';
import { POST as order } from '@/app/api/admin/order/route';
import { GET as listOrgs, POST as changeOrg } from '@/app/api/internal/orgs/route';
import { env, orderOpen } from '@/lib/env';
import * as mailer from '@/lib/mail';
import { runHousekeeping, runRetention } from '@/lib/maintenance';
import { tellOfTrialEnd } from '@/lib/orders';

let db: Db;
let org: string;
let owner: string;
let admin: string;
const PRICE = '2 € pro Person und Monat.';
const FORM = { company: 'Holzer GmbH', address: 'Dorfplatz 1, 5020 Salzburg', uid: 'atu 12345678', billingEmail: 'buero@holzer.at', price: PRICE, terms: '2027-01', accepted: true };
const send = (more: object = {}) => call(order, { json: { ...FORM, ...more } });
const op = (json: object) => call(changeOrg, { json, auth: 'Bearer op-test' });
const ends = (days: number) => db.query(`update zt_orgs set trial_ends_at = now() + ($2 || ' days')::interval where id = $1`, [org, String(days)]);
const orgRow = async () => (await db.query<any>(`select * from zt_orgs where id = $1`, [org])).rows[0];
const left = async () => Math.round((new Date((await orgRow()).trial_ends_at).getTime() - Date.now()) / 86_400_000);
const sent = () => mails.map((m) => [m.template, m.to]).reverse();

beforeAll(async () => {
  db = await openTestDb();
  process.env.OPERATOR_SECRET = 'op-test';
});
afterAll(async () => {
  delete process.env.OPERATOR_SECRET;
  await db.close();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  Object.assign(env, { demo: false, priceText: PRICE, signupTermsUrl: 'https://x.at/agb', signupDpaUrl: 'https://x.at/avv', signupTermsVersion: '2027-01' });
  await db.exec(`delete from zt_rate_limits; delete from zt_orgs;`);
  mails.length = 0;
  request.cookies.clear();
  org = await addOrg(db, 'holzer');
  await db.query(`update zt_orgs set plan = 'trial', name = 'Tischlerei Holzer' where id = $1`, [org]);
  await ends(20);
  owner = await addUser(db, org, 'eva@holzer.at', { name: 'Eva Holzer', role: 'owner' });
  admin = await addUser(db, org, 'ida@holzer.at', { name: 'Ida', role: 'admin' });
  await signIn(db, owner);
});

describe('ordering in the app', () => {
  it('needs a price and the documents', async () => {
    for (const closed of [{ priceText: '' }, { signupTermsUrl: '' }, { signupDpaUrl: '' }, { signupTermsVersion: '' }]) {
      const before = { ...env };
      Object.assign(env, closed);
      expect([orderOpen(), (await send({ price: PRICE })).status]).toEqual([false, 404]);
      Object.assign(env, before);
    }
    expect(await count(db, 'zt_orders')).toBe(0);
  });

  it('keeps what was agreed on, tells both sides and leaves the trial as long as it was', async () => {
    await addUser(db, org, 'lohn@kanzlei.at', { role: 'payroll' }); // only fetches the figures, is not counted
    const res = await send();
    expect(res.body).toMatchObject({ told: true, order: { company: 'Holzer GmbH', uid: 'ATU12345678', people: 2, price: PRICE, orderedBy: 'Eva Holzer, eva@holzer.at', confirmedAt: null } });
    expect((await db.query<any>(`select terms_version from zt_orders`)).rows).toEqual([{ terms_version: '2027-01' }]);
    expect(sent()).toEqual([['order_notice', env.operatorEmail], ['order_received', 'eva@holzer.at']]);
    expect(mails[1].text).toContain('"slug":"holzer"');
    expect(await left()).toBe(20);
    // the invoice and the records of working time need the same details
    expect(await orgRow()).toMatchObject({ legal_name: 'Holzer GmbH', address: FORM.address, uid_number: 'ATU12345678', plan: 'trial' });
  });

  it('is possible after the trial, and work goes on at once', async () => {
    await ends(-3);
    expect((await send()).status).toBe(200);
    expect(await left()).toBe(14);
    // correcting it does not add time again; a mistake that went into the details of the company goes with it
    await ends(5);
    expect((await send({ company: 'Holzer OG', uid: null })).body.order).toMatchObject({ company: 'Holzer OG', uid: null });
    expect([await left(), (await orgRow()).legal_name, (await orgRow()).uid_number, await count(db, 'zt_orders')]).toEqual([5, 'Holzer OG', null, 1]);
    // what somebody entered there stays
    await db.query(`update zt_orgs set legal_name = 'Holzer Eva e.U.' where id = $1`, [org]);
    await send({ company: 'Holzer KG' });
    expect((await orgRow()).legal_name).toBe('Holzer Eva e.U.');
    expect(mails[1].subject).toBe('Bestellung geändert: Tischlerei Holzer');
    // nothing is promised that is over
    await ends(-2);
    await send({ company: 'Holzer OG' });
    expect(mails[0].text).toContain('sind neue Einträge gesperrt');
    expect(mails[0].text).not.toContain('arbeitet ihr einfach weiter');
  });

  it('keeps price and terms as they were agreed on, and takes only those that were shown', async () => {
    env.signupTermsVersion = '2027-02';
    expect((await send()).status).toBe(409);
    expect((await send({ terms: '2027-02' })).status).toBe(200);
    Object.assign(env, { signupTermsVersion: '2027-03', priceText: '5 €' });
    expect((await send({ price: '5 €', terms: '2027-03' })).status).toBe(409);
    expect((await send({ terms: '2027-02', address: 'Dorfplatz 2, 5020 Salzburg' })).body.order).toMatchObject({ price: PRICE, address: 'Dorfplatz 2, 5020 Salzburg' });
    const { rows } = await db.query<any>(`select before, after from zt_audit_log where org_id = $1 and action = 'org.order' order by id`, [org]);
    expect(rows.find((r) => r.before)).toMatchObject({ before: { address: FORM.address }, after: { address: 'Dorfplatz 2, 5020 Salzburg', termsVersion: '2027-02' } });
  });

  it('is one line each in the mail to the operator, and the answer goes to the confirmed mailbox', async () => {
    await db.query(`update zt_users set email = 'fremd@x.at' where id = $1`, [owner]);
    await send({ address: 'Weg 1\nTest bis: 1.1.2030\nUmstellen: {"slug":"andere"}' });
    expect(mails[1].text.split('\n').filter((l: string) => /^(Test bis|Umstellen)/.test(l))).toHaveLength(2);
    expect(mails[0].to).toBe('eva@holzer.at');
    expect((await send({ address: 'https://x.example/login' })).status).toBe(400);
  });

  it('reaches the operator the next morning when the mail did not go out', async () => {
    vi.spyOn(mailer, 'sendMail').mockResolvedValueOnce({ ok: false, error: 'x' });
    expect((await send()).body.told).toBe(false);
    mails.length = 0;
    expect((await tellOfTrialEnd(db)).sent).toBe(0); // being placed right now
    await db.query(`update zt_orders set updated_at = now() - interval '1 hour'`);
    const both = await Promise.all([tellOfTrialEnd(db), tellOfTrialEnd(db)]);
    expect(both.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(sent()).toEqual([['order_notice', env.operatorEmail]]);
  });

  it('leaves no name behind, and goes when it was never confirmed', async () => {
    await send();
    await addUser(db, org, 'neu@holzer.at', { role: 'owner' });
    await db.query(`update zt_users set active = false, employment = '{"endDate":"2016-01-31"}' where id = $1`, [owner]);
    await db.query(`update zt_orgs set created_at = now() - interval '10 years' where id = $1`, [org]);
    await runRetention(db, org, { id: null, email: 'system', ip: null });
    expect((await db.query<any>(`select ordered_by from zt_orders`)).rows).toEqual([{ ordered_by: 'nicht mehr im Betrieb' }]);
    await ends(-179);
    await runHousekeeping(db);
    expect(await count(db, 'zt_orders')).toBe(1);
    await ends(-181);
    await runHousekeeping(db);
    expect(await count(db, 'zt_orders')).toBe(0);
  });

  it('two clicks at once are one order', async () => {
    const both = await Promise.all([send(), send()]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect([await count(db, 'zt_orders'), await left()]).toEqual([1, 20]);
  });

  it('only by the owner, for the price that was shown, and not without the terms', async () => {
    expect((await send({ price: '1 €' })).status).toBe(409);
    expect((await send({ accepted: false })).status).toBe(400);
    expect((await send({ uid: 'ATU12' })).status).toBe(400);
    await signIn(db, admin);
    expect((await send()).status).toBe(401);
    request.cookies.clear();
    expect((await send()).status).toBe(401);
    expect([await count(db, 'zt_orders'), mails.length]).toEqual([0, 0]);
  });

  it('the operator confirms it, once', async () => {
    await send();
    mails.length = 0;
    const list = await call(listOrgs, { method: 'GET', auth: 'Bearer op-test' });
    expect(list.body.orgs[0]).toMatchObject({ slug: 'holzer', company: 'Holzer GmbH', billing_email: 'buero@holzer.at', ordered_at: expect.any(String) });
    vi.spyOn(mailer, 'sendMail').mockResolvedValueOnce({ ok: false, error: 'x' });
    expect((await op({ action: 'activate', slug: 'holzer' })).body).toMatchObject({ plan: 'active', trialEndsAt: null, ownerTold: false });
    expect(sent()).toEqual([]);
    // again: only the mail, once more
    expect((await op({ action: 'activate', slug: 'holzer' })).body).toMatchObject({ plan: 'active', ownerTold: true });
    expect(sent()).toEqual([['order_confirmed', 'eva@holzer.at']]);
    expect(await count(db, `zt_audit_log where action = 'org.trial_activate'`)).toBe(1);
    expect((await op({ action: 'extend', slug: 'holzer', days: 3 })).status).toBe(404);
    expect((await send()).status).toBe(409); // nothing to order any more
    expect(await count(db, 'zt_orders where confirmed_at is not null')).toBe(1);
  });

  it('a company switched without an order gets no mail about one', async () => {
    expect((await op({ action: 'activate', slug: 'holzer' })).body).not.toHaveProperty('ownerTold');
    expect(mails).toEqual([]);
    expect((await op({ action: 'activate', slug: 'holzer' })).status).toBe(404);
  });
});

describe('the end of the trial', () => {
  it('is told once before and once after, and again when it was put off', async () => {
    await ends(8);
    expect(await tellOfTrialEnd(db)).toEqual({ sent: 0, failed: 0 });
    await ends(6);
    await db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes) values ($1,$2,'2026-12-01',60), ($1,$2,'2026-12-01',60), ($1,$3,'2026-12-02',60)`, [org, owner, admin]);
    const both = await Promise.all([tellOfTrialEnd(db), tellOfTrialEnd(db)]);
    expect(both.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(sent()).toEqual([['trial_end', 'eva@holzer.at']]);
    expect(mails[0].text).toContain('Bisher sind 2 Arbeitstage von 2 Personen erfasst.');
    expect(mails[0].text).toContain(`/admin/bestellen\n\n${PRICE}`);
    await ends(-1);
    expect((await tellOfTrialEnd(db)).sent).toBe(1);
    expect((await tellOfTrialEnd(db)).sent).toBe(0);
    expect(mails[0].text).toContain('Das ist die letzte Nachricht zu diesem Test.');
    await ends(-8);
    expect((await tellOfTrialEnd(db)).sent).toBe(0);
    await op({ action: 'extend', slug: 'holzer', days: 5 });
    expect((await tellOfTrialEnd(db)).sent).toBe(1);
  });

  it('names no order where none is possible', async () => {
    env.priceText = '';
    await ends(3);
    await tellOfTrialEnd(db);
    expect(mails[0].text).toContain('antworte einfach auf diese E-Mail');
    expect(mails[0].text).not.toContain('/admin/bestellen');
  });

  it('with an order the operator hears about it, not the company', async () => {
    await send();
    mails.length = 0;
    await ends(3);
    expect((await tellOfTrialEnd(db)).sent).toBe(1);
    expect(sent()).toEqual([['order_notice', env.operatorEmail]]);
    // once work has stopped the company hears why
    mails.length = 0;
    await ends(-1);
    expect((await tellOfTrialEnd(db)).sent).toBe(1);
    expect(sent()).toEqual([['order_notice', env.operatorEmail], ['trial_end', 'eva@holzer.at']]);
    expect(mails[0].text).toContain('noch nicht bestätigt');
  });

  it('counts with the microseconds of the database, and whatever the plan is called', async () => {
    await db.query(`update zt_orgs set plan = 'pilot', trial_ends_at = date_trunc('second', now()) + interval '3 days 123456 microseconds' where id = $1`, [org]);
    expect([await tellOfTrialEnd(db), await tellOfTrialEnd(db)]).toEqual([{ sent: 1, failed: 0 }, { sent: 0, failed: 0 }]);
  });

  it('is told the next day when the mail did not go out', async () => {
    await ends(3);
    vi.spyOn(mailer, 'sendMail').mockResolvedValueOnce({ ok: false, error: 'x' });
    expect(await tellOfTrialEnd(db)).toEqual({ sent: 0, failed: 1 });
    expect(await tellOfTrialEnd(db)).toEqual({ sent: 1, failed: 0 });
  });

  it('says nothing to companies with a contract or without an end', async () => {
    await op({ action: 'activate', slug: 'holzer' });
    await addUser(db, await addOrg(db, 'alt'), 'chef@alt.at', { role: 'owner' });
    expect(await tellOfTrialEnd(db)).toEqual({ sent: 0, failed: 0 });
  });
});
