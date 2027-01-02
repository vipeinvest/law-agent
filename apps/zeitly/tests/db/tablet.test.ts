import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { restAtThisHour } from '../helpers/rest';
import { createBench, nextHeadersMock, tabletJar, TZ, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as tabletsRoute from '@/app/api/admin/tablets/route';
import * as usersRoute from '@/app/api/admin/users/route';
import * as inviteRoute from '@/app/api/admin/users/invite/route';
import * as periodsRoute from '@/app/api/periods/route';
import * as pinsRoute from '@/app/api/pins/route';
import * as tabletRoute from '@/app/api/tablet/route';
import * as clockRoute from '@/app/api/tablet/clock/route';
import * as correctionRoute from '@/app/api/corrections/[id]/route';
import * as leaveRoute from '@/app/api/tablet/leave/route';
import * as timesRoute from '@/app/api/tablet/times/route';
import * as pairRoute from '@/app/api/tablet/pair/route';
import { hmac } from '@/lib/crypto';
import { env } from '@/lib/env';
import { runRetention } from '@/lib/maintenance';
import { publishWeek } from '@/lib/roster';
import { randomPin } from '@/lib/tablet';
import { addDays, localDateTimeToInstant, toISODate, weekStart } from '@/domain/time';
import { fmtTime } from '@/lib/format';

/** The shared tablet: a device connected to one company, people who identify themselves with a PIN, no login. */
let b: Bench;
let owner: string, nina: string, max: string, anna: string;
const EMPLOYMENT = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2026-09-01' };

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
  nina = await b.addUser('manager', 'Nina Leitung');
  max = await b.addUser('employee', 'Max Muster', {}, nina);
  anna = await b.addUser('employee', 'Anna Huber');
});
afterAll(async () => {
  await b.close();
});
/** Connecting signs the browser out, so tests that go on as the owner need the session again. */
async function signIn() {
  await b.db.query(`insert into zt_sessions (user_id, token_hash, expires_at) values ($1,$2, now() + interval '1 day') on conflict do nothing`, [owner, hmac(env.sessionSecret || 'dev', `token-${owner}`)]);
  await b.as(owner);
}
beforeEach(async () => {
  for (const t of ['zt_tablets', 'zt_pins', 'zt_timers', 'zt_time_entries', 'zt_shifts', 'zt_rate_limits', 'zt_audit_log', 'zt_mail_log', 'zt_client_actions', 'zt_corrections', 'zt_periods']) await b.db.query(`delete from ${t}`);
  await b.db.query(`update zt_orgs set trial_ends_at = null`);
  tabletJar.token = null;
  await signIn();
});

const newCode = async (body: object = { name: 'Küche' }) => (await b.call(tabletsRoute.POST, { body })).body as { id: string; code: string };
const pair = (code: string) => b.call(pairRoute.POST, { body: { code } });
async function connect() {
  const t = await newCode();
  expect((await pair(t.code)).status).toBe(200);
  return t.id;
}
async function pinOf(...ids: string[]): Promise<string> {
  await b.as(owner);
  const r = await b.call(pinsRoute.POST, { body: { userIds: ids } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.pins[0].pin;
}
const clock = (userId: string, pin: string, act?: object) => b.call(clockRoute.POST, { body: { userId, pin, act } });
const names = async () => (await b.call(tabletRoute.GET)).body.people?.map((p: { name: string }) => p.name);
const wrong = (pin: string) => (pin === '0258' ? '0259' : '0258');
const actions = async () => (await b.db.query<{ action: string; after: Record<string, unknown> | null; actor_id: string }>(`select action, after, actor_id from zt_audit_log order by id`)).rows;

describe('several places', () => {
  const setPlace = (id: string, location: string | null) => b.db.query(`update zt_tablets set location = $2 where id = $1`, [id, location]);
  const plan = (user: string, date: string, location: string) => b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,$3,'08:00','16:00',30,$4,'published')`, [b.orgId, user, date, location]);
  const today = () => toISODate(new Date(), TZ);
  it('marks who works at the place of the tablet: planned there this week, or booked there lately', async () => {
    const pin = await pinOf(max);
    await pinOf(anna);
    await pinOf(nina);
    const id = await connect();
    const here = async () => (await b.call(tabletRoute.GET)).body.people.filter((p: { here?: boolean }) => p.here).map((p: { name: string }) => p.name);
    await plan(max, today(), 'site:Filiale Nord');
    await plan(nina, today(), 'site:Filiale Süd');
    expect(await here()).toEqual([]); // a tablet without a place
    await setPlace(id, 'site:Filiale Nord');
    expect(await here()).toEqual(['Max Muster']);
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source) values ($1,$2,$3,$4,$5,0,'work','site:Filiale Nord','manual')`, [b.orgId, anna, addDays(today(), -5), `${addDays(today(), -5)}T08:00:00Z`, `${addDays(today(), -5)}T09:00:00Z`]);
    expect(await here()).toEqual(['Anna Huber', 'Max Muster']);
    expect((await names()).length).toBe(3);
    await plan(max, addDays(today(), 1), 'site:Filiale Süd');
    expect((await clock(max, pin)).body.shifts.map((x: { place: string | null }) => x.place)).toEqual([null, 'site:Filiale Süd']); // named where it is another one
  });
});

describe('connecting', () => {
  it('needs a code, which works once, and ends the login on the device', async () => {
    expect((await b.call(tabletRoute.GET)).status).toBe(401);
    const { code } = await newCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect((await pair('AAAA-AAAA')).status).toBe(400);
    expect((await pair(` ${code.toLowerCase().replace('-', ' ')}`)).body).toEqual({ name: 'Küche' });
    expect((await b.call(tabletsRoute.POST, { body: { name: 'Lager' } })).status).toBe(401); // signed out
    expect((await b.call(tabletRoute.GET)).status).toBe(200);
    expect((await pair(code)).status).toBe(400);
  });
  it('a code ends after half an hour', async () => {
    const { code } = await newCode();
    await b.db.query(`update zt_tablets set code_expires_at = now() - interval '1 second'`);
    expect((await pair(code)).status).toBe(400);
  });
  it('a new code moves the tablet to another device, the old one goes on until then', async () => {
    const id = await connect();
    const old = tabletJar.token;
    await signIn();
    const { code } = await newCode({ id });
    expect((await b.call(tabletRoute.GET)).status).toBe(200);
    expect((await pair(code)).status).toBe(200);
    expect((await b.call(tabletRoute.GET)).status).toBe(200);
    tabletJar.token = old;
    expect((await b.call(tabletRoute.GET)).status).toBe(401);
  });
  it('a removed tablet is shut out at once, and only admins manage tablets', async () => {
    const pin = await pinOf(max);
    const id = await connect();
    await signIn();
    await b.as(nina);
    expect((await b.call(tabletsRoute.DELETE, { method: 'DELETE', body: { id } })).status).toBe(401);
    expect((await b.call(tabletsRoute.POST, { body: { name: 'X' } })).status).toBe(401);
    await b.as(owner);
    expect((await b.call(tabletsRoute.DELETE, { method: 'DELETE', body: { id } })).status).toBe(200);
    expect((await clock(max, pin)).status).toBe(401);
  });
  it('tries are limited per internet connection', async () => {
    const tries = [];
    for (let i = 0; i < 32; i++) tries.push((await pair('BBBB-BBBB')).status);
    expect([tries.filter((s) => s === 400).length, tries.filter((s) => s === 429).length]).toEqual([30, 2]);
  });
});

describe('PINs', () => {
  beforeEach(async () => {
    await connect();
    await signIn();
  });
  it('are four digits, not the usual ones, and stand nowhere in readable form', async () => {
    for (let i = 0; i < 3000; i++) expect(randomPin()).toMatch(/^(?!(\d)\1{3}|0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210)\d{4}$/);
    const pin = await pinOf(max);
    const rows = [...(await b.db.query(`select pin_hash from zt_pins`)).rows, ...(await actions())];
    expect(rows.some((r) => Object.values(r as object).includes(pin) || JSON.stringify((r as { after?: unknown }).after ?? '').includes(pin))).toBe(false);
  });
  it('managers give them to their team, everybody to oneself, nobody to others', async () => {
    const give = async (as: string, ids: string[]) => {
      await b.as(as);
      return (await b.call(pinsRoute.POST, { body: { userIds: ids } })).status;
    };
    expect([await give(nina, [max]), await give(nina, [max, anna]), await give(max, [max]), await give(max, [anna])]).toEqual([201, 404, 201, 403]);
    expect((await b.db.query(`select user_id from zt_pins`)).rows).toEqual([{ user_id: max }]);
  });
  it('only people with a PIN who use the clock stand on the screen', async () => {
    await pinOf(max, anna);
    expect(await names()).toEqual(['Anna Huber', 'Max Muster']);
    await b.db.query(`update zt_users set employment = employment || '{"recordMode":"duration_only"}' where id = $1`, [anna]);
    expect(await names()).toEqual(['Max Muster']);
    const r = await b.call(pinsRoute.POST, { body: { userIds: [anna] } });
    expect([r.status, r.body.error]).toEqual([400, expect.stringContaining('Anna Huber')]);
    await b.db.query(`update zt_users set employment = employment || '{"recordMode":"full"}' where id = $1`, [anna]);
    await b.call(pinsRoute.DELETE, { method: 'DELETE', body: { userId: max } });
    expect(await names()).toEqual(['Anna Huber']);
  });
  it('five wrong ones make the person wait, also when sent at once, and a new PIN ends the wait', async () => {
    const pin = await pinOf(max);
    const tries = await Promise.all(Array.from({ length: 8 }, () => clock(max, wrong(pin))));
    expect([tries.filter((r) => r.status === 403).length, tries.filter((r) => r.status === 429).length]).toEqual([5, 3]);
    expect((await clock(max, pin)).status).toBe(429);
    const fresh = await pinOf(max);
    expect((await clock(max, pin)).status).toBe(pin === fresh ? 200 : 403);
    expect((await clock(max, fresh)).status).toBe(200);
  });
  it('thirty wrong ones in a day need a new PIN; right ones do not count', async () => {
    const pin = await pinOf(max);
    for (let i = 0; i < 40; i++) expect((await clock(max, pin)).status).toBe(200);
    for (let i = 0; i < 30; i++) {
      await b.db.query(`delete from zt_rate_limits where key like 'pin:now:%'`);
      expect((await clock(max, wrong(pin))).status).toBe(403);
    }
    await b.db.query(`delete from zt_rate_limits where key like 'pin:now:%'`);
    const r = await clock(max, pin);
    expect([r.status, r.body.error]).toEqual([429, expect.stringContaining('neue PIN')]);
  });
  it('of one person do not open another, and people of another company are unknown', async () => {
    const pin = await pinOf(max);
    let annas = await pinOf(anna);
    while (annas === pin) annas = await pinOf(anna);
    expect((await clock(anna, pin)).status).toBe(403);
    const org = (await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('andere', 'Andere GmbH') returning id`)).rows[0].id;
    const user = (await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name, employment) values ($1, 'x@andere.at', 'Xaver', $2) returning id`, [org, JSON.stringify(EMPLOYMENT)])).rows[0].id;
    await b.db.query(`insert into zt_pins (user_id, org_id, pin_hash) values ($1,$2,'x')`, [user, org]);
    expect((await clock(user, pin)).status).toBe(404);
    expect(await names()).toEqual(['Anna Huber', 'Max Muster']);
  });
  it('people of the same name carry their number on slip and screen, and without one get no PIN', async () => {
    const [one, two] = [await b.addUser('employee', 'Paul Moser'), await b.addUser('employee', 'paul moser')];
    const give = () => b.call(pinsRoute.POST, { body: { userIds: [one, two] } });
    await b.db.query(`update zt_users set personnel_no = '12' where id = $1`, [one]);
    await b.db.query(`update zt_users set personnel_no = null where id = $1`, [two]);
    expect((await give()).body.pins.map((p: { name: string }) => p.name)).toEqual(['Paul Moser (Nr. 12)', 'paul moser (ohne Nummer)']);
    expect(await names()).toEqual(expect.arrayContaining(['Paul Moser (Nr. 12)', 'paul moser (ohne Nummer)']));
    await b.db.query(`update zt_users set personnel_no = null where id = $1`, [one]);
    const r = await give();
    expect([r.status, r.body.error]).toEqual([400, expect.stringContaining('Personalnummern')]);
    await b.db.query(`delete from zt_users where id = any($1::uuid[])`, [[one, two]]);
  });
  it('end with the account', async () => {
    const pin = await pinOf(max);
    await b.db.query(`update zt_users set active = false where id = $1`, [max]);
    expect([await names(), (await clock(max, pin)).status]).toEqual([[], 404]);
    await b.db.query(`update zt_users set active = true where id = $1`, [max]);
  });
});

describe('clocking', () => {
  let pin: string;
  beforeEach(async () => {
    await connect();
    await signIn();
    pin = await pinOf(max);
    await b.as(null);
  });
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

  it('says from when on one may work again where the next shift would be too early', async () => {
    const today = toISODate(new Date(), TZ);
    const night = restAtThisHour(today, fmtTime(new Date().toISOString(), TZ));
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, type, source) values ($1,$2,$3,$4,$5,'work','timer')`, [b.orgId, max, night.worked, localDateTimeToInstant(night.worked, night.from, TZ), localDateTimeToInstant(night.to < night.from ? today : night.worked, night.to, TZ)]);
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,$4,$5,'published')`, [b.orgId, max, night.planned, night.start, night.end]);
    expect((await clock(max, pin)).body.restUntil).toBe(localDateTimeToInstant(night.planned, night.until, TZ));
    await clock(max, pin, { action: 'start', at: at(0) });
    expect((await clock(max, pin)).body.restUntil).toBeNull();
  });

  it('books start, break and end for the person, and the log names the tablet', async () => {
    expect((await clock(max, pin)).body).toMatchObject({ name: 'Max Muster', clock: { startedAt: null }, days: [], shifts: [] });
    const start = at(60);
    expect((await clock(max, pin, { action: 'start', at: start })).body.clock.startedAt).toBe(start);
    expect((await clock(max, pin, { action: 'break_start', at: at(40) })).body.clock.breakStartedAt).toEqual(expect.any(String));
    expect((await clock(max, pin, { action: 'break_end', at: at(30) })).body.clock.breakStartedAt).toBeNull();
    const r = await clock(max, pin, { action: 'stop', at: at(0) });
    expect(r.body.clock.startedAt).toBeNull();
    const entries = r.body.days.flatMap((d: { entries: Array<{ minutes: number; breakMinutes: number }> }) => d.entries);
    expect([entries.reduce((n: number, e: { minutes: number }) => n + e.minutes, 0), entries.reduce((n: number, e: { breakMinutes: number }) => n + e.breakMinutes, 0)]).toEqual([50, 10]);
    const { rows } = await b.db.query<{ user_id: string; created_by: string }>(`select distinct user_id, created_by from zt_time_entries`);
    expect(rows).toEqual([{ user_id: max, created_by: max }]);
    const log = (await actions()).filter((a) => a.action.startsWith('timer') || a.action.startsWith('entry'));
    expect(log.length).toBeGreaterThan(1);
    for (const a of log) expect([a.actor_id, a.after?.tablet], a.action).toEqual([max, 'Küche']);
  });
  it('a tap that is sent again counts once', async () => {
    const act = { action: 'start', at: at(1), clientId: '7d9f0b52-6a3c-4a55-9d0e-0c0a4d1c1e11' };
    const first = await clock(max, pin, act);
    const again = await clock(max, pin, act);
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(again.body.clock.startedAt).toBe(first.body.clock.startedAt);
    expect((await b.db.query(`select 1 from zt_timers`)).rows).toHaveLength(1);
  });
  it('a forgotten clock needs the end', async () => {
    await b.db.query(`insert into zt_timers (user_id, org_id, started_at) values ($1,$2, now() - interval '20 hours')`, [max, b.orgId]);
    expect((await clock(max, pin, { action: 'stop' })).body).toMatchObject({ details: { code: 'clock_too_long' } });
    expect((await clock(max, pin, { action: 'stop', endedAt: at(12 * 60) })).body.clock.startedAt).toBeNull();
  });
  it('without the right PIN nothing is booked, and other actions are not possible', async () => {
    expect((await clock(max, wrong(pin), { action: 'start' })).status).toBe(403);
    expect((await clock(max, pin, { action: 'discard' })).status).toBe(400);
    expect((await b.db.query(`select 1 from zt_timers`)).rows).toHaveLength(0);
  });
  it('nobody books for a colleague by adding a userId', async () => {
    await clock(max, pin, { action: 'start', userId: anna });
    expect((await b.db.query(`select user_id from zt_timers`)).rows).toEqual([{ user_id: max }]);
  });
  it('after the trial a running clock ends, a new one does not start', async () => {
    await clock(max, pin, { action: 'start', at: at(5) });
    await b.db.query(`update zt_orgs set trial_ends_at = now() - interval '1 minute'`);
    expect((await clock(max, pin, { action: 'stop' })).status).toBe(200);
    expect((await clock(max, pin, { action: 'start' })).status).toBe(402);
  });
  it('shows own shifts of the coming week without notes, and nothing of the last week but the bookings', async () => {
    const today = toISODate(new Date(), TZ);
    for (const [user, status] of [[max, 'published'], [max, 'draft'], [anna, 'published']]) await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status, note) values ($1,$2,$3,$4,'15:00',$5,'geheim')`, [b.orgId, user, addDays(today, 1), status === 'draft' ? '06:00' : '07:00', status]);
    await b.entry(max, addDays(today, -3), '08:00', '12:00');
    await b.entry(max, addDays(today, -9), '08:00', '12:00');
    const { body } = await clock(max, pin);
    expect(body.shifts).toEqual([{ date: addDays(today, 1), start: '07:00', end: '15:00', place: null }]);
    expect(body.days.map((d: { date: string }) => d.date)).toEqual([addDays(today, -3)]);
    expect(JSON.stringify(body)).not.toMatch(/geheim|employment|email/);
  });
});

describe('people without an e-mail address', () => {
  const create = (more: object = {}) => b.call(usersRoute.POST, { body: { email: null, name: 'Karim Küche', role: 'employee', personnelNo: null, managerId: null, sendInvite: true, sendOnboarding: true, employment: EMPLOYMENT, ...more } });
  beforeEach(async () => {
    await b.db.query(`delete from zt_users where name like 'K%'`);
  });
  it('several can be created and get no mail; other roles need an address', async () => {
    expect([(await create()).status, (await create({ name: 'Kati Küche' })).status]).toEqual([201, 201]);
    expect((await b.db.query(`select 1 from zt_mail_log`)).rows).toHaveLength(0);
    expect((await create({ role: 'manager' })).status).toBe(400);
  });
  it('an address can be added and taken away; without one the login ends, and a manager keeps theirs', async () => {
    const id = (await create()).body.user.id;
    const patch = (body: object) => b.call(usersRoute.PATCH, { method: 'PATCH', body: { id, ...body } });
    expect((await patch({ role: 'manager' })).status).toBe(400);
    expect((await patch({ email: 'Karim@Example.at' })).status).toBe(200);
    expect((await b.user(id)).email).toBe('karim@example.at');
    await b.db.query(`insert into zt_sessions (user_id, token_hash, expires_at) values ($1,'k', now() + interval '1 day')`, [id]);
    expect((await patch({ email: null })).status).toBe(200);
    expect((await b.db.query(`select 1 from zt_sessions where user_id = $1`, [id])).rows).toHaveLength(0);
    expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id: nina, email: null } })).status).toBe(400);
  });
  it('an address that somebody has already is refused with the name', async () => {
    const id = (await create()).body.user.id;
    const taken = (await b.user(max)).email;
    const r = await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id, email: taken } });
    expect([r.status, r.body.error]).toEqual([409, 'Diese E-Mail-Adresse ist bereits angelegt (Max Muster).']);
    expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id: max, email: taken } })).status).toBe(200);
  });
  it('invitation and reminder say what is missing', async () => {
    const id = (await create()).body.user.id;
    for (const r of [await b.call(inviteRoute.POST, { body: { userId: id } }), await b.call(periodsRoute.POST, { body: { action: 'remind', userId: id, year: 2026, month: 11 } })]) expect([r.status, r.body.error]).toEqual([400, expect.stringContaining('keine E-Mail-Adresse')]);
  });
  it('a published plan names them, because nobody writes to them', async () => {
    const id = (await create()).body.user.id;
    const monday = addDays(weekStart(toISODate(new Date(), TZ)), 14);
    for (const u of [id, max]) await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time) values ($1,$2,$3,'07:00','15:00')`, [b.orgId, u, monday]);
    const r = await publishWeek(b.db, await b.session(owner), { id: owner, email: null }, monday, { force: true });
    expect([r.noAddress, r.notSent, r.mailed]).toEqual([['Karim Küche'], [], 1]);
    await b.db.query(`update zt_shifts set status = 'draft', start_time = '08:00', published = null where user_id = $1`, [id]);
    expect((await publishWeek(b.db, await b.session(owner), { id: owner, email: null }, monday, { force: true })).mailed).toBe(0);
  });
  it('the yearly deletion run covers them, PIN included', async () => {
    const id = (await create()).body.user.id;
    await pinOf(id);
    await b.db.query(`update zt_users set active = false, employment = employment || '{"startDate":"2010-01-01","endDate":"2012-05-31"}' where id = $1`, [id]);
    await runRetention(b.db, b.orgId, { id: owner, email: null });
    expect((await b.db.query(`select 1 from zt_pins`)).rows).toHaveLength(0);
    expect((await b.user(id)).name).not.toContain('Karim');
  });
});

describe('days off', () => {
  const at = (n: number) => addDays(toISODate(new Date(), TZ), n);
  // a Monday that is no matter when this runs in the coming weeks
  const monday = weekStart(at(21));
  const ask = (dateFrom: string, dateTo = dateFrom, more: object = {}) => ({ ask: { clientId: randomUUID(), type: 'vacation', dateFrom, dateTo, ...more } });
  let pin: string;
  const leave = (act?: object, code = pin) => b.call(leaveRoute.POST, { body: { userId: max, pin: code, act } });
  const stored = async () => (await b.db.query<{ id: string; status: string; type: string }>(`select id, status, type from zt_absences where deleted_at is null order by date_from`)).rows;
  beforeEach(async () => {
    await b.db.query(`delete from zt_absences`);
    pin = await pinOf(max);
    await connect();
  });

  it('are asked for once, however often the same is sent, and the manager gets a mail', async () => {
    const same = ask(monday, addDays(monday, 1));
    const first = await leave(same);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.saved.absence).toEqual({ status: 'requested' });
    expect(first.body.items).toMatchObject([{ type: 'vacation', from: monday, to: addDays(monday, 1), status: 'requested', reason: null }]);
    const again = await leave(same);
    expect([again.status, again.body.saved, again.body.items.length]).toEqual([200, undefined, 1]);
    expect((await b.db.query(`select 1 from zt_mail_log where template = 'absence_request'`)).rows).toHaveLength(1);
    const log = (await b.db.query<{ actor_id: string; via: string }>(`select * from zt_audit_log where action = 'absence.create'`)).rows;
    expect(log).toHaveLength(1);
    expect(log[0].actor_id).toBe(max);
    expect(JSON.stringify(log[0])).toContain('Küche');
    // other days that overlap are refused as in the app
    expect((await leave(ask(addDays(monday, 1), addDays(monday, 2)))).status).toBe(409);
  });

  it('are stored once when the same is sent twice at a time, and two different halves of a day are two requests', async () => {
    const half = ask(monday, monday, { halfDay: true });
    const both = await Promise.all([leave(half), leave(half)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await stored()).toHaveLength(1);
    expect((await leave(ask(monday, monday, { halfDay: true }))).body.saved.absence.status).toBe('requested');
    expect(await stored()).toHaveLength(2);
    expect((await leave(ask(monday, monday, { halfDay: true }))).status).toBe(409);
  });

  it('say nothing of sick leave when the days are taken, nor of pages that are not here', async () => {
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,'sick','approved')`, [b.orgId, max, monday]);
    const taken = await leave(ask(monday));
    expect([taken.status, taken.body.error]).toEqual([409, 'In diesem Zeitraum ist schon eine Abwesenheit eingetragen oder beantragt. Bitte wähle andere Tage.']);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,$3,$4,'submitted')`, [b.orgId, max, Number(monday.slice(0, 4)), Number(monday.slice(5, 7))]);
    const closed = await leave(ask(addDays(monday, 1)));
    expect([closed.status, closed.body.error]).toEqual([409, 'Dieser Monat ist schon abgeschlossen. Bitte sprich mit deiner Führungskraft.']);
    await b.db.query(`delete from zt_periods`);
  });

  it('need the PIN, a day from today on, and a type that others nearby may see', async () => {
    expect((await leave(ask(monday), wrong(pin))).status).toBe(403);
    expect((await leave(ask(at(-1)))).status).toBe(400);
    expect((await leave(ask(at(500)))).status).toBe(400);
    expect((await leave(ask(monday, monday, { type: 'sick' }))).status).toBe(400);
    expect((await leave(ask(monday, addDays(monday, 1), { halfDay: true }))).status).toBe(400);
    expect(await stored()).toEqual([]);
    tabletJar.token = null;
    expect((await leave()).status).toBe(401);
  });

  it('show the decision with its reason, and never sick leave', async () => {
    await leave(ask(monday));
    expect((await clock(max, pin)).body.leaveDecided).toBe(false);
    const [{ id }] = await stored();
    await b.db.query(`update zt_absences set status = 'rejected', decided_by = $2, decided_at = now(), decision_note = 'Inventur' where id = $1`, [id, nina]);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, created_by, decided_at, note) values ($1,$2,$3,$3,'sick','approved',$2, now(), 'Grippe')`, [b.orgId, max, addDays(monday, 7)]);
    const { body } = await leave();
    expect(body.items).toEqual([{ id, type: 'vacation', from: monday, to: monday, halfDay: false, minutes: null, status: 'rejected', reason: 'Inventur' }]);
    const seen = await clock(max, pin);
    expect(seen.body.leaveDecided).toBe(true);
    expect(JSON.stringify([body, seen.body])).not.toMatch(/sick|Grippe/);
    // two weeks later it is no news any more
    await b.db.query(`update zt_absences set decided_at = now() - interval '16 days'`);
    expect((await clock(max, pin)).body.leaveDecided).toBe(false);
    // the days can be asked for again
    expect((await leave(ask(monday))).body.saved.absence.status).toBe('requested');
  });

  it('are withdrawn while nobody has decided, only by the person', async () => {
    await leave(ask(monday));
    const [{ id }] = await stored();
    await signIn();
    const other = await pinOf(anna);
    expect((await b.call(leaveRoute.POST, { body: { userId: anna, pin: other, act: { withdraw: id } } })).status).toBe(200);
    expect(await stored()).toHaveLength(1);
    await b.db.query(`update zt_absences set status = 'approved', decided_by = $1, decided_at = now()`, [nina]);
    expect((await leave({ withdraw: id })).status).toBe(409);
    await b.db.query(`update zt_absences set status = 'requested', decided_by = null, decided_at = null`);
    // days that have passed without a decision still stand there
    await b.db.query(`update zt_absences set date_from = $1, date_to = $1`, [at(-30)]);
    expect((await leave()).body.items).toHaveLength(1);
    const twice = await Promise.all([leave({ withdraw: id }), leave({ withdraw: id })]);
    expect(twice.map((r) => [r.status, r.body.items])).toEqual([[200, []], [200, []]]);
    expect((await leave({ withdraw: id })).status).toBe(200); // the answer got lost, sent once more
    expect(await stored()).toEqual([]);
  });

  it('can be looked at after the trial, not asked for', async () => {
    await b.db.query(`update zt_orgs set trial_ends_at = now() - interval '1 day'`);
    expect((await leave()).status).toBe(200);
    expect((await leave(ask(monday))).status).toBe(402);
  });
});

describe('wrong times', () => {
  const at = (n: number) => addDays(toISODate(new Date(), TZ), n);
  const day = at(-1);
  let pin: string;
  const times = (act?: object, userId = max, code = pin) => b.call(timesRoute.POST, { body: { userId, pin: code, act } });
  const add = (more: object = {}) => ({ add: { clientId: randomUUID(), date: day, start: '08:00', end: '12:00', breakMinutes: 0, reason: 'forgot_in', ...more } });
  const change = (id: string, more: object = {}) => ({ change: { clientId: randomUUID(), id, start: '08:00', end: '17:30', breakMinutes: 30, reason: 'forgot_out', ...more } });
  const entries = async () => (await b.db.query<{ id: string; start_at: string; end_at: string; location: string; break_minutes: number }>(`select id, start_at, end_at, location, break_minutes from zt_time_entries where deleted_at is null order by start_at`)).rows;
  const decide = async (id: string, body: object = { decision: 'apply' }, who = nina) => {
    await b.as(who);
    return b.call(correctionRoute.PATCH, { method: 'PATCH', body, params: { id } });
  };
  beforeEach(async () => {
    pin = await pinOf(max);
    await connect();
  });

  it('are reported in an open month, change nothing by themselves, and the manager takes them over', async () => {
    await b.entry(max, day, '08:00', '12:00', 0);
    const [before] = await entries();
    const act = change(before.id);
    const first = await times(act);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.entries).toMatchObject([{ id: before.id, start: '08:00', end: '12:00', asked: true }]);
    expect(first.body.items).toMatchObject([{ status: 'open', answer: null }]);
    expect(first.body.items[0].text).toContain('08:00 – 17:30 statt 08:00 – 12:00');
    expect(await entries()).toEqual([before]);
    // the same once more counts once, another one for the same booking does not go
    expect([(await times(act)).status, (await times(change(before.id))).status]).toEqual([200, 409]);
    const mails = (await b.db.query<{ to_email: string; template: string }>(`select * from zt_mail_log where template = 'correction_request'`)).rows;
    expect(mails).toHaveLength(1);
    expect((await clock(max, pin)).body.timesDecided).toBe(false);
    const done = await decide(first.body.items[0].id);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const [after] = await entries();
    expect([after.id, after.break_minutes, Date.parse(after.end_at) - Date.parse(after.start_at)]).toEqual([before.id, 30, 9.5 * 3600_000]);
    expect((await clock(max, pin)).body.timesDecided).toBe(true);
    expect((await times()).body.items).toMatchObject([{ status: 'applied' }]);
    const log = (await actions()).find((a) => a.action === 'correction.request')!;
    expect(log.actor_id).toBe(max);
    expect(log.after).toMatchObject({ reason: 'Ausstempeln vergessen' });
  });

  it('can be a missing booking, which gets the place of the tablet, or one too many', async () => {
    const missing = await times(add());
    expect((await decide(missing.body.items[0].id)).status).toBe(200);
    const [e] = await entries();
    expect(e.location).toBe('office');
    const gone = await times({ remove: { clientId: randomUUID(), id: e.id, reason: 'twice' } });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect((await decide(gone.body.items[0].id)).status).toBe(200);
    expect(await entries()).toEqual([]);
  });

  it('show a refusal with its reason, and an open one can be taken back once or twice', async () => {
    const { body } = await times(add());
    expect((await decide(body.items[0].id, { decision: 'reject', reason: 'Da war Betriebsurlaub' })).status).toBe(200);
    expect((await times()).body.items).toMatchObject([{ status: 'rejected', answer: 'Da war Betriebsurlaub' }]);
    expect((await times({ withdraw: body.items[0].id })).status).toBe(409);
    const id = (await times(add())).body.items.find((i: { status: string }) => i.status === 'open').id;
    expect([(await times({ withdraw: id })).status, (await times({ withdraw: id })).status]).toEqual([200, 200]);
    expect((await times()).body.items).toHaveLength(1);
  });

  it('are checked: what cannot be, what is booked already, other people, a running clock, the end of the trial', async () => {
    await b.entry(max, day, '08:00', '12:00', 0);
    const status = async (act: object) => (await times(act)).status;
    expect(await status(add({ start: '11:00', end: '13:00' }))).toBe(409);
    expect(await status(add({ start: '12:00', end: '13:00' }))).toBe(200);
    expect(await status(add({ start: '13:00', end: '12:30' }))).toBe(400); // 23 and a half hours
    expect(await status(add({ start: '13:00', end: '14:00', breakMinutes: 60 }))).toBe(400);
    expect(await status(add({ date: at(1) }))).toBe(400);
    expect(await status(add({ date: at(-60) }))).toBe(400);
    expect(await status(add({ start: '14:00', end: '15:00', reason: 'other' }))).toBe(400);
    await b.entry(anna, day, '08:00', '12:00', 0);
    const hers = (await b.db.query<{ id: string }>(`select id from zt_time_entries where user_id = $1`, [anna])).rows[0].id;
    expect(await status(change(hers))).toBe(409);
    const request = (await times()).body.items[0].id;
    await signIn();
    const other = await pinOf(anna);
    await connect();
    expect((await times({ withdraw: request }, anna, other)).status).toBe(409);
    await b.db.query(`insert into zt_timers (user_id, org_id, started_at) values ($1,$2, now() - interval '40 hours')`, [max, b.orgId]);
    expect(await status(add({ start: '18:00', end: '19:00' }))).toBe(409);
    await b.db.query(`delete from zt_timers`);
    await b.db.query(`update zt_orgs set trial_ends_at = now() - interval '1 day'`);
    expect(await status(add({ start: '18:00', end: '19:00' }))).toBe(402);
    expect((await times()).status).toBe(200);
  });

  it('follow a booking that the clock ended some seconds later, and leave its seconds alone', async () => {
    await b.entry(max, day, '08:00', '12:00', 0);
    await b.entry(max, day, '12:00', '14:00', 0);
    await b.db.query(`update zt_time_entries set end_at = end_at + interval '40 seconds' where start_at = (select min(start_at) from zt_time_entries)`);
    await b.db.query(`update zt_time_entries set start_at = start_at + interval '50 seconds' where start_at = (select max(start_at) from zt_time_entries)`);
    const [, second] = await entries();
    const r = await times(change(second.id, { start: '12:00', end: '15:00', breakMinutes: 0 }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await decide(r.body.items[0].id)).status).toBe(200);
    expect(new Date((await entries())[1].start_at).getTime()).toBe(new Date(second.start_at).getTime());
    expect((await times(add({ start: '15:00', end: '16:00' }))).status).toBe(200);
    // told on the page: at the tablet 404 is about the PIN
    await b.db.query(`update zt_time_entries set deleted_at = now()`);
    expect((await times(change(second.id))).status).toBe(409);
  });

  it('show and take back only what the person asked for', async () => {
    await b.db.query(`insert into zt_corrections (org_id, user_id, requested_by, action, change, date_from, date_to, reason) values ($1,$2,$3,'entry_create',$4,$5,$5,'intern')`, [b.orgId, max, nina, JSON.stringify({ date: day, start: '08:00', end: '09:00', breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null }), day]);
    expect((await times()).body.items).toEqual([]);
    const { id } = (await b.db.query<{ id: string }>(`select id from zt_corrections`)).rows[0];
    expect((await times({ withdraw: id })).status).toBe(409);
  });

  it('do not mention absences', async () => {
    await b.db.query(`insert into zt_corrections (org_id, user_id, requested_by, action, change, date_from, date_to, reason) values ($1,$2,$2,'absence_create',$3,$4,$4,'x')`, [b.orgId, max, JSON.stringify({ dateFrom: day, dateTo: day, type: 'sick', halfDay: false, note: null }), day]);
    expect((await times()).body.items).toEqual([]);
  });
});

describe('jobs at the tablet', () => {
  const project = async (code: string) => (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name) values ($1,$2,$2) returning id`, [b.orgId, code])).rows[0].id;
  const staff = (on: boolean) => b.db.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ staffProjects: on })]);
  const booked = async () => (await b.db.query<{ name: string | null }>(`select p.name from zt_time_entries e left join zt_projects p on p.id = e.project_id where e.user_id = $1 order by e.start_at`, [max])).rows.map((r) => r.name);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const act = (action: string, rest: object = {}) => ({ action, clientId: randomUUID(), ...rest });
  afterEach(async () => {
    await staff(false);
    await b.db.query(`delete from zt_time_entries where org_id = $1`, [b.orgId]);
    await b.db.query(`delete from zt_projects where org_id = $1`, [b.orgId]);
  });

  it('somebody goes on with another job: what was so far is booked', async () => {
    const [first, second] = [await project('Golf'), await project('Passat')];
    const pin = await pinOf(max);
    await connect();
    const started = await clock(max, pin, act('start', { projectId: first, at: ago(120) }));
    const r = await clock(max, pin, act('switch', { projectId: second, at: ago(30), startedAt: started.body.clock.startedAt }));
    expect([r.status, r.body.clock.projectId]).toEqual([200, second]);
    expect(r.body.recent[0]).toBe(first);
    expect(await booked()).toEqual(['Golf']);
  });

  it('a new one is entered with the same tap, and sending it again changes nothing', async () => {
    await staff(true);
    const pin = await pinOf(max);
    await connect();
    const seen = await clock(max, pin);
    expect([seen.body.mayAdd, seen.body.projects]).toEqual([true, []]);
    const start = act('start', { newProject: { name: 'W-12345A', customer: 'Berger' }, at: ago(90) });
    const started = await clock(max, pin, start);
    expect(started.body.projects.map((p: { name: string }) => p.name)).toEqual(['W-12345A']);
    expect(started.body.clock.projectId).toBe(started.body.projects[0].id);
    const change = act('switch', { newProject: { name: 'W-999B' }, at: ago(20), startedAt: started.body.clock.startedAt });
    expect((await clock(max, pin, change)).status).toBe(200);
    expect((await clock(max, pin, change)).status).toBe(200);
    expect(await booked()).toEqual(['W-12345A']);
    expect((await b.db.query(`select 1 from zt_projects where org_id = $1`, [b.orgId])).rows).toHaveLength(2);
  });

  it('not where the office enters the jobs, and not after the trial', async () => {
    const pin = await pinOf(max);
    await connect();
    expect((await clock(max, pin)).body.mayAdd).toBe(false);
    expect((await clock(max, pin, act('start', { newProject: { name: 'Golf' } }))).status).toBe(403);
    await staff(true);
    await b.db.query(`update zt_orgs set trial_ends_at = now() - interval '1 day' where id = $1`, [b.orgId]);
    expect((await clock(max, pin, act('start', { newProject: { name: 'Golf' } }))).status).toBe(402);
    expect((await b.db.query(`select 1 from zt_projects where org_id = $1`, [b.orgId])).rows).toHaveLength(0);
  });
});
