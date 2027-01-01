import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, pdfText, tabletJar, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as placesRoute from '@/app/api/admin/places/route';
import * as orgRoute from '@/app/api/admin/org/route';
import * as shiftsRoute from '@/app/api/admin/shifts/route';
import * as tabletsRoute from '@/app/api/admin/tablets/route';
import * as correctionsRoute from '@/app/api/corrections/route';
import * as correctionRoute from '@/app/api/corrections/[id]/route';
import * as entriesRoute from '@/app/api/entries/route';
import * as entryRoute from '@/app/api/entries/[id]/route';
import * as inspectionRoute from '@/app/api/export/inspection/route';
import * as pinsRoute from '@/app/api/pins/route';
import * as adoptRoute from '@/app/api/plan/adopt/route';
import * as clockRoute from '@/app/api/tablet/clock/route';
import * as pairRoute from '@/app/api/tablet/pair/route';
import * as timerRoute from '@/app/api/timer/route';
import * as v1 from '@/app/api/v1/[...path]/route';
import { createApiKey } from '@/lib/apikeys';
import { evaluateUserMonth } from '@/lib/period';
import { approvePeriod } from '@/lib/periods';
import { orgPlaces, placeToday } from '@/lib/places';
import { hmac } from '@/lib/crypto';
import { env } from '@/lib/env';
import { buildJournalPdf } from '@/lib/export/journal-pdf';
import { buildProjectsXlsx } from '@/lib/export/payroll-xlsx';
import { addDays, toISODate } from '@/domain/time';

/** Places of work that a company names itself: in the clock, bookings, the plan, the tablet and what goes out. */
let b: Bench;
let owner: string, u: string;
const W = 'site:Werkstatt';
const HALLE = 'site:Halle 2';
const today = () => toISODate(new Date(), 'Europe/Vienna');

const save = async (list: string[], standard = list[0], renamed: Array<{ from: string; to: string }> = [], known?: string[]) => b.call(placesRoute.PATCH, { method: 'PATCH', body: { list, standard, renamed, known: known ?? orgPlaces(await b.org()).list } });
async function set(list: string[], standard = list[0], renamed: Array<{ from: string; to: string }> = []) {
  await signIn();
  const r = await save(list, standard, renamed);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}
/** Connecting a tablet signs the browser out. */
async function signIn() {
  await b.db.query(`insert into zt_sessions (user_id, token_hash, expires_at) values ($1,$2, now() + interval '1 day') on conflict do nothing`, [owner, hmac(env.sessionSecret || 'dev', `token-${owner}`)]);
  await b.as(owner);
}
const book = (date: string, location: string, more: object = {}) => b.call(entriesRoute.POST, { body: { date, start: '08:00', end: '12:00', breakMinutes: 0, location, ...more } });
const located = async () => (await b.db.query<{ location: string }>(`select location from zt_time_entries where user_id = $1 and deleted_at is null order by date, start_at`, [u])).rows.map((r) => r.location);
const timer = (body: object) => b.call(timerRoute.POST, { body });

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_tablets', 'zt_pins', 'zt_timers', 'zt_corrections', 'zt_time_entries', 'zt_shifts', 'zt_shift_templates', 'zt_audit_log', 'zt_periods', 'zt_client_actions']) await b.db.query(`delete from ${t}`);
  await b.db.query(`update zt_orgs set settings = settings - 'places'`);
  tabletJar.token = null;
  u = await b.addUser('employee', 'Willi Werk', { startDate: '2026-01-01' }, owner);
  await signIn();
});

describe('settings', () => {
  it('store names, order and the preselected place, and leave the other settings alone', async () => {
    await set([W, 'site: Küche  hinten ', 'remote'], W);
    const places = { list: [W, 'site:Küche hinten', 'remote'], standard: W, former: [] };
    const org = await b.org();
    expect([orgPlaces(org), org.settings.normalWeeklyMinutes]).toEqual([places, 2400]);
    expect((await b.db.query(`select action from zt_audit_log`)).rows).toEqual([{ action: 'org.places' }]);
    expect((await b.call(orgRoute.PATCH, { method: 'PATCH', body: { rules: { roundingMinutes: 5 } } })).status).toBe(200);
    expect(orgPlaces(await b.org())).toEqual(places);
  });
  it('refuse names that are double, empty, too long or a web address', async () => {
    for (const list of [[W, 'site:werkstatt'], ['site:büro', 'remote'], ['site:   '], ['site:www.example.at'], [`site:${'x'.repeat(41)}`], [], Array.from({ length: 21 }, (_, i) => `site:Ort ${i}`), ['kitchen'], [`site:${'\u0958'.repeat(30)}`]]) expect((await save(list)).status, JSON.stringify(list)).toBe(400);
    expect((await save([W], 'remote')).status).toBe(400);
    expect(orgPlaces(await b.org()).list).toEqual(['office', 'remote', 'field']);
  });
  it('stay when other settings are saved at the same moment', async () => {
    const query = b.db.query.bind(b.db);
    let meanwhile = true;
    // the places are saved right after the other request has read the company
    b.db.query = (async (sql: string, params?: unknown[]) => {
      const r = await query(sql, params);
      if (meanwhile && /select \* from zt_orgs where id = \$1$/.test(sql)) {
        meanwhile = false;
        expect((await save([W])).status).toBe(200);
      }
      return r;
    }) as typeof b.db.query;
    const r = await b.call(orgRoute.PATCH, { method: 'PATCH', body: { laborBudgetWeekly: 100, theme: { radius: 'soft' } } });
    b.db.query = query;
    expect([r.status, meanwhile]).toEqual([200, false]);
    const org = await b.org();
    expect([orgPlaces(org).list, org.settings.laborBudgetWeekly, org.settings.normalWeeklyMinutes]).toEqual([[W], 100, 2400]);
  });
  it('are not overwritten by a page that was opened before somebody else changed them', async () => {
    await set([W, 'office'], 'office');
    await set([HALLE, 'office'], 'office', [{ from: W, to: HALLE }]);
    expect((await save([W, 'site:Lager', 'office'], 'office', [], [W, 'office'])).status).toBe(409);
    expect((await save(['site:Garage', 'office'], 'office', [{ from: W, to: 'site:Garage' }], [W, 'office'])).status).toBe(409);
    expect(orgPlaces(await b.org())).toEqual({ list: [HALLE, 'office'], standard: 'office', former: [[W, HALLE]] });
  });
  it('are for admins only', async () => {
    for (const role of ['employee', 'manager', 'payroll'] as const) {
      await b.as(await b.addUser(role, 'Ohne Rechte'));
      expect((await save([W])).status).toBe(401);
    }
  });
});

describe('bookings', () => {
  it('take a place of the company, under its name of today, and no other', async () => {
    await set([W, 'remote']);
    await b.as(u);
    expect((await book('2026-10-05', W)).status).toBe(201);
    expect((await book('2026-10-06', HALLE)).status).toBe(400);
    await set([HALLE, 'remote'], HALLE, [{ from: W, to: HALLE }]);
    await b.as(u);
    // a page opened before the change still sends the earlier name
    expect((await book('2026-10-06', W)).status).toBe(201);
    expect(await located()).toEqual([W, HALLE]);
  });
  it('keep a place that is gone when something else is changed', async () => {
    await set([W]);
    await b.as(u);
    const { entry } = (await book('2026-10-05', W)).body;
    await set(['remote']);
    await b.as(u);
    const patch = (body: object) => b.call(entryRoute.PATCH, { method: 'PATCH', params: { id: entry.id }, body });
    expect((await patch({ note: 'Ölwechsel', location: W })).status).toBe(200);
    expect(await located()).toEqual([W]);
    expect((await patch({ location: 'remote' })).status).toBe(200);
    expect((await patch({ location: W })).status).toBe(400);
  });
  it('that were asked for in a closed month are made as asked, also when the place is gone by then', async () => {
    await set([W]);
    await b.as(u);
    await book('2026-10-05', W);
    await approvePeriod(b.db, await b.session(owner), { id: owner, email: null, ip: null }, u, 2026, 10);
    const ask = (location: string) => b.call(correctionsRoute.POST, { body: { action: 'entry_create', reason: 'vergessen', entry: { date: '2026-10-06', start: '08:00', end: '12:00', breakMinutes: 0, location } } });
    expect((await ask(HALLE)).status).toBe(400);
    const asked = await ask(W);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    await set(['remote']);
    const r = await b.call(correctionRoute.PATCH, { method: 'PATCH', params: { id: asked.body.id }, body: { decision: 'apply' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await located()).toEqual([W, W]);
  });
});

describe('the clock', () => {
  it('starts at the place chosen, and at the preselected one when that is gone', async () => {
    await set([W, 'remote']);
    await b.as(u);
    expect((await timer({ action: 'start', location: W })).body.location).toBe(W);
    await timer({ action: 'discard' });
    expect((await timer({ action: 'start', location: HALLE })).body.location).toBe(W);
    await timer({ action: 'discard' });
    expect((await timer({ action: 'start' })).body.location).toBe(W);
    expect((await timer({ action: 'update', location: 'remote' })).body.location).toBe('remote');
    expect((await timer({ action: 'update', location: HALLE })).status).toBe(400);
    expect((await timer({ action: 'update', note: 'x' })).body.location).toBe('remote');
    await timer({ action: 'update', location: W });
    await set(['remote']);
    await b.as(u);
    expect((await timer({ action: 'update', location: W, note: 'y' })).body.location).toBe(W);
  });
  it("is offered with the place of today's shift, otherwise with the last place in the company", async () => {
    await set([W, 'office', 'remote'], 'office');
    const place = async (planned?: string) => placeToday(b.db, await b.org(), u, planned as never);
    expect(await place()).toBe('office');
    await b.as(u);
    await book('2026-10-05', W);
    await book('2026-10-06', 'office', { type: 'travel' });
    await book('2026-10-07', 'remote');
    expect([await place(), await place('remote'), await place(HALLE)]).toEqual([W, 'remote', W]);
    await set([HALLE, 'office'], 'office', [{ from: W, to: HALLE }]);
    expect(await place()).toBe(HALLE);
    await set(['office', 'remote']);
    expect(await place()).toBe('office');
  });
  it('suggests no telework because of an earlier day, with or without own places', async () => {
    await b.as(u);
    await book('2026-10-05', 'remote');
    expect(await placeToday(b.db, await b.org(), u)).toBe('office');
    await set([W, 'office', 'remote'], 'office');
    expect(await placeToday(b.db, await b.org(), u)).toBe('office');
  });
});

describe('the shared tablet', () => {
  const clock = (pin: string, action: string) => b.call(clockRoute.POST, { body: { userId: u, pin, act: { action } } });
  it('offers the project of the shift, and without a place of its own books that of the shift', async () => {
    await set([W, HALLE, 'office'], 'office');
    const made = await b.call(tabletsRoute.POST, { body: { name: 'Ohne Ort' } });
    const { pins } = (await b.call(pinsRoute.POST, { body: { userIds: [u] } })).body;
    expect((await b.call(pairRoute.POST, { body: { code: made.body.code } })).status).toBe(200);
    const project = async (code: string, active: boolean) => (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name, active) values ($1,$2,$2,$3) returning id`, [b.orgId, code, active])).rows[0].id;
    const [known, closed] = [await project('OBJ-1', true), await project('OBJ-2', false)];
    const open = async () => (await b.call(clockRoute.POST, { body: { userId: u, pin: pins[0].pin } })).body.project;
    expect(await open()).toBeNull();
    // the whole day, so that the time of the test does not matter
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status, location, project_id) values ($1,$2,$3,'00:00','23:59','published',$4,$5)`, [b.orgId, u, today(), HALLE, known]);
    expect(await open()).toBe(known);
    await b.db.query(`update zt_shifts set project_id = $1`, [closed]);
    expect(await open()).toBeNull(); // nobody could choose it in the list
    expect((await clock(pins[0].pin, 'start')).status).toBe(200);
    expect((await b.db.query<{ location: string }>(`select location from zt_timers where user_id = $1`, [u])).rows[0].location).toBe(HALLE);
  });
  it('books the place it stands at', async () => {
    await set([W, 'office'], 'office');
    const made = await b.call(tabletsRoute.POST, { body: { name: 'Tablet', location: W } });
    const { pins } = (await b.call(pinsRoute.POST, { body: { userIds: [u] } })).body;
    expect((await b.call(pairRoute.POST, { body: { code: made.body.code } })).status).toBe(200);
    const started = async () => {
      expect((await clock(pins[0].pin, 'start')).status).toBe(200);
      const { rows } = await b.db.query<{ location: string }>(`select location from zt_timers where user_id = $1`, [u]);
      await b.db.query(`delete from zt_timers`);
      return rows[0].location;
    };
    expect(await started()).toBe(W);
    await set([HALLE, 'office'], 'office', [{ from: W, to: HALLE }]);
    expect(await started()).toBe(HALLE);
    await set(['remote', 'office'], 'remote');
    expect(await started()).toBe('remote');
    const move = (location: string | null) => b.call(tabletsRoute.PATCH, { method: 'PATCH', body: { id: made.body.id, location } });
    expect([(await move('office')).status, await started()]).toEqual([200, 'office']);
    expect([(await move(null)).status, await started()]).toEqual([200, 'remote']);
    expect((await move(HALLE)).status).toBe(400);
  });
  it.each([
    ['the old name goes to a new place at once', [[['site:Werkstatt alt', W], [{ from: W, to: 'site:Werkstatt alt' }]]], 'site:Werkstatt alt'],
    ['two places swap their names', [[[HALLE, W], [{ from: W, to: HALLE }, { from: HALLE, to: W }]]], HALLE],
    ['the old name goes to a new place later', [[['site:Neubau'], [{ from: W, to: 'site:Neubau' }]], [['site:Neubau', W], []]], 'site:Neubau'],
  ] as Array<[string, Array<[string[], Array<{ from: string; to: string }>]>, string]>)('stays where it is when %s, like templates, shifts and running clocks', async (_, steps, expected) => {
    await set([W, HALLE]);
    await b.call(tabletsRoute.POST, { body: { name: 'Tablet', location: W } });
    await b.call(shiftsRoute.POST, { body: { action: 'template', name: 'Früh', start: '07:00', end: '15:00', breakMinutes: 30, location: W } });
    const { shift } = (await b.call(shiftsRoute.POST, { body: { action: 'upsert', shift: { userId: u, date: today(), start: '08:00', end: '12:00', breakMinutes: 0, location: W } } })).body;
    await b.db.query(`update zt_shifts set published = jsonb_build_object('userId', user_id, 'location', location, 'note', 'n')`);
    await b.as(u);
    await book('2026-10-05', W);
    await timer({ action: 'start', location: W });
    for (const [list, renamed] of steps) await set([...list, 'office'], 'office', renamed);
    const places = async (table: string) => (await b.db.query<{ location: string }>(`select location from ${table}`)).rows.map((r) => r.location);
    for (const table of ['zt_tablets', 'zt_shift_templates', 'zt_shifts', 'zt_timers']) expect(await places(table), table).toEqual([expected]);
    expect((await b.db.query(`select published from zt_shifts where id = $1`, [shift.id])).rows).toEqual([{ published: { userId: u, location: expected, note: 'n' } }]);
    expect(await located()).toEqual([W]);
  });
  it('takes no place that does not exist', async () => {
    expect((await b.call(tabletsRoute.POST, { body: { name: 'Tablet', location: W } })).status).toBe(400);
    expect((await b.db.query(`select 1 from zt_tablets`)).rows).toEqual([]);
  });
});

describe('the plan', () => {
  it('holds own places and passes them on to the bookings under their name of today', async () => {
    await set([W, 'office']);
    const date = addDays(today(), -1);
    const upsert = (location: string, more: object = {}) => b.call(shiftsRoute.POST, { body: { action: 'upsert', shift: { userId: u, date, start: '08:00', end: '12:00', breakMinutes: 0, location, ...more } } });
    expect((await upsert(HALLE)).status).toBe(400);
    const { shift } = (await upsert(W)).body;
    expect((await b.call(shiftsRoute.POST, { body: { action: 'template', name: 'Früh', start: '07:00', end: '15:00', breakMinutes: 30, location: HALLE } })).status).toBe(400);
    expect((await b.call(shiftsRoute.POST, { body: { action: 'template', name: 'Früh', start: '07:00', end: '15:00', breakMinutes: 30, location: W } })).status).toBe(200);
    await b.db.query(`update zt_shifts set status = 'published'`);
    await set([HALLE, 'office'], HALLE, [{ from: W, to: HALLE }]);
    // the shift can still be edited although it has the earlier name
    expect((await upsert(W, { id: shift.id })).status).toBe(200);
    await b.db.query(`update zt_shifts set status = 'published', published = null`);
    await b.as(u);
    expect((await b.call(adoptRoute.POST, { body: { from: date, to: date } })).body.created).toBe(1);
    expect(await located()).toEqual([HALLE]);
  });
});

describe('what goes out', () => {
  it('names the place in the sheets, the PDF and the API', async () => {
    const long = 'site:Filiale Graz am Hauptplatz Obergeschoss';
    await set([W, long, 'office', 'remote']);
    await b.as(u);
    await book('2026-10-05', W);
    await book('2026-10-05', long, { start: '13:00', end: '16:00' });
    await book('2026-10-06', 'office');
    await book('2026-10-07', 'remote');
    const mine = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 10);
    expect(mine.summary.byLocation).toEqual({ [W]: 240, [long]: 180, office: 240, remote: 240 });
    expect(mine.summary.remoteOnlyDays).toBe(1);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildProjectsXlsx(await b.org(), { year: 2026, month: 10, employees: [mine] } as never)) as never);
    const sheet = wb.getWorksheet('Arbeitsorte')!;
    const cells = (n: number) => (sheet.getRow(n).values as unknown[]).slice(1);
    expect(cells(1)).toEqual(['Mitarbeiter', 'Büro h', 'Telearbeit h', 'Außendienst h', 'Reine Telearbeitstage', 'Filiale Graz am Hauptplatz Obergeschoss h', 'Werkstatt h']);
    expect(cells(2)).toEqual(['Willi Werk', 4, 4, 0, 1, 3, 4]);

    const pdf = (await pdfText(await buildJournalPdf([mine]))).replace(/\s+/g, ' ');
    for (const part of ['Werkstatt', 'Filiale Graz am', 'Obergeschoss']) expect(pdf).toContain(part);

    const folder = await b.as(owner).then(() => b.call(inspectionRoute.GET, { url: `/api/export/inspection?from=2026-10&to=2026-10&userId=${u}` }));
    const inspection = (await pdfText(new Uint8Array(await folder.res.arrayBuffer()))).replace(/\s+/g, ' ');
    for (const part of ['Werkstatt', 'Hauptplatz', 'Obergesch']) expect(inspection).toContain(part);
    expect(inspection).not.toContain('…');

    const { key } = await createApiKey(b.db, b.orgId, 'Test', ['read:time'], { id: owner, email: null });
    const api = await b.call(v1.GET, { url: '/api/v1/time-entries?from=2026-10-01&to=2026-10-31', params: { path: ['time-entries'] }, headers: { authorization: `Bearer ${key}` } });
    expect(api.body.data.map((e: { location: string; site: string | null }) => [e.location, e.site])).toEqual([['office', 'Werkstatt'], ['office', 'Filiale Graz am Hauptplatz Obergeschoss'], ['office', null], ['remote', null]]);
  });
});
