import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as departments from '@/app/api/admin/departments/route';
import * as placesApi from '@/app/api/admin/places/route';
import { apiSession } from '@/lib/auth';
import { laborCosts } from '@/lib/departments';
import * as shifts from '@/app/api/admin/shifts/route';
import { guestsOf } from '@/lib/guests';
import { listOpenShifts } from '@/lib/open-shifts';
import { orgPlaces } from '@/lib/places';
import { openShifts } from '@/lib/replacement';

/** A place can belong to a department: work there counts for it, and its manager sees who comes from other teams. */
let b: Bench;
let boss: string, nora: string, sven: string, eva: string, tom: string;
let north: string, south: string;
const [NORTH, SOUTH, HQ] = ['site:Filiale Nord', 'site:Filiale Süd', 'site:Zentrale'];
const shift = async (user: string, date: string, location: string, more: { status?: string; start?: string; end?: string; department?: string } = {}) =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, department_id) values ($1,$2,$3,$4,$5,30,$6,$7,$8) returning id`, [b.orgId, user, date, more.start ?? '08:00', more.end ?? '16:30', location, more.status ?? 'published', more.department ?? null])).rows[0].id;
const worked = async (user: string, date: string, start: string, end: string, location: string) => b.db.query(`update zt_time_entries set location = $2 where id = $1`, [await b.entry(user, date, start, end), location]);
const setPlaces = async (body: object = {}) => {
  const known = orgPlaces(await b.org()).list;
  return b.call(placesApi.PATCH, { body: { known, list: [NORTH, SOUTH, HQ, 'office'], standard: 'office', ...body } });
};
const costs = async (today = '2027-02-10') => {
  const r = await laborCosts(b.db, await b.org(), '2027-02-01', '2027-02-07', today);
  return Object.fromEntries(r.rows.map((x) => [x.department?.name ?? '–', Object.fromEntries(x.people.map((p) => [p.name, [p.plan.minutes / 60, p.actual.minutes / 60, p.forecast.minutes / 60, p.unbooked / 60, p.unplanned.minutes / 60]]))]));
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-03T09:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  nora = await b.addUser('manager', 'Nora Nord');
  sven = await b.addUser('manager', 'Sven Süd');
  eva = await b.addUser('employee', 'Eva Frei', { hourlyCost: 20 }, nora);
  tom = await b.addUser('employee', 'Tom Voll', { hourlyCost: 30 }, sven);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
  await b.as(boss);
  const create = async (name: string, add: string[]) => (await b.call(departments.POST, { body: { name, add } })).body.department.id as string;
  north = await create('Nord', [nora, eva]);
  south = await create('Süd', [sven, tom]);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_time_entries', 'zt_absences']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.db.query(`update zt_orgs set settings = settings - 'places' where id = $1`, [b.orgId]);
  await b.as(boss);
  expect((await setPlaces({ departments: { [NORTH]: north, [SOUTH]: south } })).status).toBe(200);
});

describe('the department of a place', () => {
  const stored = async () => orgPlaces(await b.org()).departments;
  it('goes along with a new name, stays when an older page saves, and ends with the place', async () => {
    expect(await stored()).toEqual({ [NORTH]: north, [SOUTH]: south });
    await setPlaces({ list: ['site:Hauptplatz', SOUTH, 'office'], renamed: [{ from: NORTH, to: 'site:Hauptplatz' }] });
    expect(await stored()).toEqual({ 'site:Hauptplatz': north, [SOUTH]: south });
    await setPlaces({ list: [SOUTH, 'office'] });
    expect(await stored()).toEqual({ [SOUTH]: south });
    await setPlaces({ list: [SOUTH, 'office'], departments: {} });
    expect(await stored()).toBeUndefined();
  });
  it('is one of the company, and only of a place that is offered', async () => {
    expect((await setPlaces({ departments: { [NORTH]: '00000000-0000-4000-8000-000000000000' } })).status).toBe(400);
    await setPlaces({ departments: { [NORTH]: north, 'site:Gibt es nicht': south } });
    expect(await stored()).toEqual({ [NORTH]: north });
  });
  it('ends with the department, and places can still be saved', async () => {
    const gone = (await b.call(departments.POST, { body: { name: 'Alt' } })).body.department.id as string;
    await setPlaces({ departments: { [NORTH]: gone, [SOUTH]: south } });
    expect((await b.call(departments.DELETE, { body: { id: gone } })).status).toBe(200);
    expect(await stored()).toEqual({ [SOUTH]: south });
    expect((await setPlaces({ departments: await stored() })).status).toBe(200);
    // a page that was opened before sends the old one again
    expect((await setPlaces({ departments: { [NORTH]: gone } })).status).toBe(400);
  });
});

describe('costs', () => {
  it('count where the work was: plan by the place of the shift, hours by the place of the booking', async () => {
    await shift(eva, '2027-02-01', NORTH);
    await worked(eva, '2027-02-01', '08:00', '16:00', NORTH);
    await shift(eva, '2027-02-02', SOUTH); // lent, and not booked
    await shift(tom, '2027-02-02', HQ); // a place of no department: as at home
    await worked(tom, '2027-02-02', '08:00', '12:00', HQ);
    await worked(tom, '2027-02-03', '08:00', '12:00', NORTH); // one day at two places
    await worked(tom, '2027-02-03', '13:00', '15:00', SOUTH);
    expect(await costs()).toEqual({
      Nord: { 'Eva Frei': [8, 8, 8, 0, 0], 'Tom Voll': [0, 4, 4, 0, 4] },
      Süd: { 'Eva Frei': [8, 0, 0, 8, 0], 'Tom Voll': [8, 6, 6, 0, 2] }, // no shift on the third at all
    });
  });
  it('a booking without a place of its own goes where the shift of the day was', async () => {
    await shift(eva, '2027-02-01', 'office', { department: south });
    await worked(eva, '2027-02-01', '08:00', '16:00', 'office');
    expect(await costs()).toEqual({ Nord: {}, Süd: { 'Eva Frei': [8, 8, 8, 0, 0] } });
  });
  it('the second part of a night shift goes where the shift was, and a day with a shift is not one without', async () => {
    await shift(tom, '2027-02-01', 'office', { department: north, start: '20:00', end: '04:30' });
    await worked(tom, '2027-02-01', '20:00', '23:30', 'office');
    await worked(tom, '2027-02-02', '00:30', '04:30', 'office');
    expect(await costs()).toMatchObject({ Nord: { 'Tom Voll': [8, 7.5, 7.5, 0, 4] } });
    await b.db.query(`delete from zt_time_entries`);
    await b.db.query(`delete from zt_shifts`);
    await shift(tom, '2027-02-01', SOUTH);
    await worked(tom, '2027-02-01', '08:00', '16:00', NORTH);
    expect(await costs()).toEqual({ Nord: { 'Tom Voll': [0, 8, 8, 0, 0] }, Süd: { 'Tom Voll': [8, 0, 0, 0, 0] } });
  });
  it('today counts once, also when the clock runs at another place than planned', async () => {
    await shift(eva, '2027-02-03', NORTH);
    await worked(eva, '2027-02-03', '08:00', '10:00', SOUTH);
    expect(await costs('2027-02-03')).toEqual({ Nord: { 'Eva Frei': [8, 0, 8, 0, 0] }, Süd: {} });
  });
  it('a department that is gone counts as none', async () => {
    const gone = (await b.call(departments.POST, { body: { name: 'Alt' } })).body.department.id as string;
    await setPlaces({ departments: { [NORTH]: gone } });
    await b.db.query(`delete from zt_departments where id = $1`, [gone]);
    await shift(tom, '2027-02-01', NORTH);
    expect(await costs()).toEqual({ Nord: {}, Süd: { 'Tom Voll': [8, 0, 0, 8, 0] } });
  });
});

describe('people from other teams', () => {
  const guests = async (who: string) => {
    await b.as(who);
    return (await guestsOf(b.db, (await apiSession())!, '2027-02-01', '2027-02-07')).map((g) => [g.name, g.date, g.start, g.away]);
  };
  it('are seen by the manager they come to, as published, without what is nobody\'s business', async () => {
    await shift(tom, '2027-02-04', NORTH);
    await shift(tom, '2027-02-05', NORTH, { status: 'draft' });
    await shift(tom, '2027-02-06', SOUTH);
    await shift(eva, '2027-02-04', NORTH);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-04','2027-02-04','sick','approved')`, [b.orgId, tom]);
    expect(await guests(nora)).toEqual([['Tom Voll', '2027-02-04', '08:00', true]]);
    expect(await guests(sven)).toEqual([]);
    expect(await guests(boss)).toEqual([]); // has them all in the plan
    await b.as(nora);
    expect(JSON.stringify(await guestsOf(b.db, (await apiSession())!, '2027-02-01', '2027-02-07'))).not.toMatch(/sick|Krank|note/);
  });
  it('who has left since was there up to the last day, and nobody of the own team is a guest', async () => {
    for (const u of [eva, tom]) for (const day of ['2027-02-01', '2027-02-02']) await shift(u, day, NORTH);
    await b.db.query(`update zt_users set active = false, employment = employment || '{"endDate":"2027-02-01"}' where id = any($1::uuid[])`, [[eva, tom]]);
    expect(await guests(nora)).toEqual([['Tom Voll', '2027-02-01', '08:00', false]]);
    await b.db.query(`update zt_users set active = true, employment = employment - 'endDate' where id = any($1::uuid[])`, [[eva, tom]]);
  });
  it('also without places, when the shift was given to them from this department', async () => {
    await shift(tom, '2027-02-04', 'office', { department: north });
    expect(await guests(nora)).toEqual([['Tom Voll', '2027-02-04', '08:00', false]]);
  });
  it('are only those from elsewhere: who belongs to the same department under another manager is at home there', async () => {
    await b.db.query(`update zt_users set department_id = $2 where id = $1`, [eva, south]);
    await shift(tom, '2027-02-04', SOUTH);
    await shift(sven, '2027-02-05', NORTH);
    expect(await guests(nora)).toEqual([['Sven Süd', '2027-02-05', '08:00', false]]);
    await b.db.query(`update zt_users set department_id = $2 where id = $1`, [eva, north]);
  });
  it('without departments, a shift given away by somebody of the team, whoever has it now and whoever has asked', async () => {
    const sara = await b.addUser('employee', 'Sara Süd', {}, sven);
    const id = await shift(sara, '2027-02-04', 'office');
    await b.db.query(`insert into zt_shift_offers (org_id, shift_id, user_id, offered, status, created_by) values ($1,$2,$3,$4,'accepted',$5)`, [b.orgId, id, tom, JSON.stringify({ userId: eva, date: '2027-02-04', start: '08:00', end: '16:30', breakMinutes: 30, location: 'office', projectId: null, note: null }), boss]);
    expect(await guests(nora)).toEqual([['Sara Süd', '2027-02-04', '08:00', false]]);
    await b.db.query(`update zt_users set active = false where id = $1`, [sara]);
  });
});

describe('the department a shift was planned for', () => {
  const post = async (body: object) => {
    await b.as(boss);
    const r = await b.call(shifts.POST, { body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const rows = async (from: string) => (await b.db.query<{ user_id: string | null; department_id: string | null }>(`select user_id, department_id from zt_shifts where org_id = $1 and date >= $2`, [b.orgId, from])).rows;
  it('goes along into another week, also as a shift without a person', async () => {
    await shift(tom, '2027-02-04', 'office', { department: north });
    await post({ action: 'copy', fromMonday: '2027-02-01', toMonday: '2027-02-08' });
    expect(await rows('2027-02-08')).toEqual([{ user_id: tom, department_id: north }]);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-18','2027-02-18','vacation','approved')`, [b.orgId, tom]);
    await post({ action: 'copy', fromMonday: '2027-02-01', toMonday: '2027-02-15', absentAsOpen: true });
    expect(await rows('2027-02-15')).toEqual([{ user_id: null, department_id: north }]);
  });
  it('stays when somebody else gets it and when they give it back', async () => {
    const id = await shift(tom, '2027-02-04', 'office', { department: north });
    const give = (userId: string) => post({ action: 'upsert', shift: { id, userId, date: '2027-02-04', start: '08:00', end: '16:30', breakMinutes: 30, location: 'office' } });
    await give(eva);
    expect(await rows('2027-02-01')).toEqual([{ user_id: eva, department_id: north }]);
    await b.as(nora);
    expect((await guestsOf(b.db, (await apiSession())!, '2027-02-01', '2027-02-07')).map((g) => g.name)).toEqual(['Tom Voll']); // as employees know it
    await give(tom);
    expect(await rows('2027-02-01')).toEqual([{ user_id: tom, department_id: north }]);
  });
  it('of a shift nobody has yet is that of its place, also for who may plan it', async () => {
    await post({ action: 'open', shift: { date: '2027-02-04', start: '08:00', end: '16:30', breakMinutes: 30, location: NORTH, departmentId: south } });
    await b.as(nora);
    expect((await listOpenShifts(b.db, (await apiSession())!, '2027-02-01', '2027-02-07')).map((x) => x.date)).toEqual(['2027-02-04']);
    expect((await openShifts(b.db, (await apiSession())!, '2027-02-01', '2027-02-07')).map((x) => x.countsFor)).toEqual([north]);
  });
});

describe('surcharges in the costs', () => {
  const pays = (rules: object[]) => b.db.query(`update zt_orgs set settings = settings || jsonb_build_object('allowances', $2::jsonb) where id = $1`, [b.orgId, JSON.stringify(rules.map((r, i) => ({ id: `1111111${i}-1111-4111-8111-111111111111`, from: '2027-01', label: `Zuschlag ${i}`, code: '', place: null, minMinutes: 0, days: 'all', unit: 'h', amount: null, departmentId: null, ...r })))]);
  const money = async () => {
    const r = await laborCosts(b.db, await b.org(), '2027-02-01', '2027-02-07', '2027-02-03');
    return Object.fromEntries(r.rows.map((x) => [x.department?.name ?? '–', [x.plan, x.actual, x.forecast].map((f) => [f.cost, f.surcharge])]));
  };
  const early = { kind: 'hours', window: { start: '04:00', end: '06:00' }, percent: 50 };
  const sunday = { kind: 'work', days: 'sunday', percent: 100 };
  it('of what was worked and of what is planned, in the department worked for', async () => {
    await pays([early, sunday]);
    await shift(eva, '2027-02-01', SOUTH, { start: '04:00', end: '12:30' });
    await worked(eva, '2027-02-01', '05:00', '13:00', SOUTH);
    await shift(tom, '2027-02-07', NORTH, { start: '08:00', end: '16:30' });
    // Eva at 20 €: two early hours planned, one worked; Tom at 30 € on Sunday
    expect(await money()).toEqual({ Nord: [[480, 240], [0, 0], [480, 240]], Süd: [[180, 20], [170, 10], [170, 10]] });
  });
  it('not where the salary covers them, and not without a percentage', async () => {
    await pays([{ ...early, percent: undefined }, sunday]);
    await shift(eva, '2027-02-04', NORTH, { start: '04:00', end: '12:30' });
    await shift(tom, '2027-02-07', SOUTH, { start: '08:00', end: '16:30' });
    await b.db.query(`update zt_users set employment = employment || '{"allIn":true}' where id = $1`, [tom]);
    expect(await money()).toEqual({ Nord: [[160, 0], [0, 0], [160, 0]], Süd: [[240, 0], [0, 0], [240, 0]] });
    await b.db.query(`update zt_users set employment = employment - 'allIn' where id = $1`, [tom]);
    await b.db.query(`update zt_orgs set settings = settings - 'allowances' where id = $1`, [b.orgId]);
  });
});
