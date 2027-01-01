import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as one from '@/app/api/absences/[id]/route';
import * as preview from '@/app/api/absences/preview/route';
import * as vacation from '@/app/api/admin/vacation/route';
import { unpaidShare } from '@/lib/vacation';

let b: Bench;
let boss: string, lea: string, mia: string;
beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Bernd Boss', { recordsTime: false });
  mia = await b.addUser('manager', 'Mia Lead');
  lea = await b.addUser('employee', 'Lea Lehrling', { startDate: '2026-01-01', trackingStart: '2026-01-01' }, mia);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.db.query(`delete from zt_absences`);
  await b.db.query(`delete from zt_time_entries`);
  await b.as(mia);
});
const rows = async (u = lea) => (await b.db.query<{ id: string; date_from: string; date_to: string; series: string | null; type: string; status: string }>(`select id, date_from, date_to, series, type, status from zt_absences where user_id = $1 and deleted_at is null order by date_from`, [u])).rows;
const school = { type: 'training', dateFrom: '2026-09-14', dateTo: '2026-10-11', weekdays: [3], note: 'Berufsschule' };

describe('a day off every week', () => {
  it('is entered once, one entry for each day', async () => {
    const r = await b.call(absences.POST, { body: { userId: lea, ...school } });
    expect([r.status, r.body.days, r.body.skipped]).toEqual([201, 4, 0]);
    const all = await rows();
    expect(all.map((x) => [x.date_from, x.date_to, x.type, x.status])).toEqual(['2026-09-16', '2026-09-23', '2026-09-30', '2026-10-07'].map((d) => [d, d, 'training', 'approved']));
    expect(new Set(all.map((x) => x.series)).size).toBe(1);
  });
  it('leaves out days that are taken or free anyway, and says how many', async () => {
    await b.call(absences.POST, { body: { userId: lea, type: 'vacation', dateFrom: '2026-09-21', dateTo: '2026-09-25' } });
    await b.entry(lea, '2026-09-30', '08:00', '16:00');
    // 26 October is a public holiday on a Monday
    const r = await b.call(absences.POST, { body: { userId: lea, ...school, dateTo: '2026-11-01', weekdays: [1, 3] } });
    expect(r.status).toBe(201);
    expect((await rows()).filter((x) => x.type === 'training').map((x) => x.date_from)).toEqual(['2026-09-14', '2026-09-16', '2026-09-28', '2026-10-05', '2026-10-07', '2026-10-12', '2026-10-14', '2026-10-19', '2026-10-21', '2026-10-28']);
    expect([r.body.days, r.body.skipped]).toEqual([10, 4]);
  });
  it('for school also on days without work, as these count for the week of young people, but not on public holidays', async () => {
    const u = await b.addUser('employee', 'Alex Azubi', { startDate: '2026-01-01', trackingStart: '2026-01-01', workDays: [2, 3, 4, 5, 6] }, mia);
    const r = await b.call(absences.POST, { body: { userId: u, ...school, dateFrom: '2026-10-12', dateTo: '2026-11-08', weekdays: [1] } });
    expect([r.status, r.body.skipped]).toEqual([201, 1]);
    expect((await rows(u)).map((x) => x.date_from)).toEqual(['2026-10-12', '2026-10-19', '2026-11-02']);
    // anything else makes no sense on a day that is free
    expect((await b.call(absences.POST, { body: { userId: u, ...school, type: 'unpaid', weekdays: [7] } })).status).toBe(409);
  });
  it('asks only for the months that it touches', async () => {
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,9,'approved')`, [b.orgId, lea]);
    const r = await b.call(absences.POST, { body: { userId: lea, ...school, dateFrom: '2026-09-28', weekdays: [5] } });
    expect([r.status, (await rows())[0]?.date_from]).toEqual([201, '2026-10-02']);
    expect((await b.call(absences.POST, { body: { userId: lea, ...school } })).status).toBe(409);
    await b.db.query(`delete from zt_periods`);
  });
  it('can be ended from one day on', async () => {
    await b.call(absences.POST, { body: { userId: lea, ...school } });
    const third = (await rows())[2];
    expect((await b.call(one.DELETE, { params: { id: third.id }, url: `/api/absences/${third.id}?series=1` })).status).toBe(200);
    expect((await rows()).map((x) => x.date_from)).toEqual(['2026-09-16', '2026-09-23']);
  });
  it('is for managers, needs a day that fits, and is at most a year long', async () => {
    const post = async (more: object) => (await b.call(absences.POST, { body: { userId: lea, ...school, ...more } })).status;
    expect(await post({ dateTo: '2027-10-01' })).toBe(400);
    expect(await post({ dateFrom: '2026-09-14', dateTo: '2026-09-15' })).toBe(400);
    expect(await post({ type: 'sick' })).toBe(400);
    await b.as(lea);
    expect((await b.call(absences.POST, { body: school })).status).toBe(403);
    expect(await rows()).toEqual([]);
  });
});

describe('before a request is sent', () => {
  const ask = async (q: string) => (await b.call(preview.GET, { url: `/api/absences/preview?${q}` })).body;
  it('says how many days it takes and what is left', async () => {
    await b.as(boss);
    await b.call(vacation.POST, { body: { userId: lea, kind: 'start', date: '2026-01-01', days: 20 } });
    await b.as(lea);
    expect(await ask('type=vacation&from=2026-10-19&to=2026-10-30')).toEqual({ days: 9, left: 11 });
    expect(await ask('type=vacation&from=2026-10-20&to=2026-10-20&half=1')).toEqual({ days: 0.5, left: 19.5 });
    expect(await ask('type=vacation&from=2026-10-24&to=2026-10-26')).toEqual({ days: 0, left: 20 });
    // what is taken already is said before, not after
    await b.as(mia);
    await b.call(absences.POST, { body: { userId: lea, type: 'vacation', dateFrom: '2026-11-09', dateTo: '2026-11-10' } });
    await b.as(lea);
    expect((await ask('type=vacation&from=2026-11-10&to=2026-11-11')).problem).toContain('Am 10.11.2026 ist bereits Urlaub eingetragen.');
    await b.db.query(`delete from zt_absences`);
    expect(await ask('type=special_leave&from=2026-10-19&to=2026-10-20')).toEqual({ days: 2, left: null });
    expect(await rows()).toEqual([]);
  });
  it('takes nothing off for days that the start of the account has in it already', async () => {
    const u = await b.addUser('employee', 'Mitte Jahr', { startDate: '2020-01-01' }, mia);
    await b.as(boss);
    await b.call(vacation.POST, { body: { userId: u, kind: 'start', date: '2026-07-01', days: 12 } });
    expect(await ask(`type=vacation&from=2026-06-08&to=2026-06-12&userId=${u}`)).toEqual({ days: 5, left: 12 });
    expect(await ask(`type=vacation&from=2026-06-29&to=2026-07-03&userId=${u}`)).toEqual({ days: 5, left: 9 });
  });
  it('only for people one may see', async () => {
    const other = await b.addUser('employee', 'Otto Other');
    expect((await b.call(preview.GET, { url: `/api/absences/preview?type=vacation&from=2026-10-19&to=2026-10-20&userId=${other}` })).status).toBe(404);
    await b.as(lea);
    expect((await b.call(preview.GET, { url: '/api/absences/preview?type=vacation&from=2026-10-20&to=2026-10-19' })).status).toBe(400);
  });
});

describe('a long time without pay', () => {
  const share = async (u: string, today = '2026-06-15') => unpaidShare(b.db, await b.org(), await b.user(u), today);
  it('says by how many days parental leave makes the vacation of the year shorter', async () => {
    const u = await b.addUser('employee', 'Dani Karenz', { startDate: '2020-01-01', workDays: [1, 2], weeklyMinutes: 960, vacationDaysPerYear: 10 }, mia);
    await b.as(boss);
    await b.call(vacation.POST, { body: { userId: u, kind: 'start', date: '2026-01-01', days: 14 } });
    await b.call(absences.POST, { body: { userId: u, type: 'unpaid', dateFrom: '2025-11-01', dateTo: '2026-05-31' } });
    expect(await share(u)).toEqual({ from: '2026-01-01', to: '2026-05-31', days: -4.14 });
    expect((await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-01-01', days: -4.14, note: 'Karenz' } })).status).toBe(201);
    expect(await share(u)).toBeNull();
  });
  it('not for a few days, and not where nobody knows what was open', async () => {
    const u = await b.addUser('employee', 'Kurt Kurz', { startDate: '2020-01-01' }, mia);
    await b.as(boss);
    await b.call(absences.POST, { body: { userId: u, type: 'unpaid', dateFrom: '2026-03-01', dateTo: '2026-05-31' } });
    expect(await share(u)).toBeNull();
    await b.call(vacation.POST, { body: { userId: u, kind: 'start', date: '2026-01-01', days: 25 } });
    expect(await share(u)).toMatchObject({ from: '2026-03-01', to: '2026-05-31' });
    await b.db.query(`update zt_absences set date_to = '2026-03-20' where user_id = $1`, [u]);
    expect(await share(u)).toBeNull();
  });
});
