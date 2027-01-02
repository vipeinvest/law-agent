import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';

/** Entering an absence afterwards: over recorded times it is asked, and shifts without anybody are named. */
let b: Bench;
let boss: string, anna: string;
const enter = (body: object) => b.call(absences.POST, { body: { dateFrom: '2027-02-02', dateTo: '2027-02-04', type: 'vacation', ...body } });
const stored = async () => (await b.db.query(`select 1 from zt_absences where deleted_at is null`)).rows.length;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-10T09:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  anna = await b.addUser('employee', 'Anna Frei', {}, boss);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences', 'zt_time_entries']) await b.db.query(`delete from ${t}`);
  await b.as(boss);
});

it('asks before days with recorded times become days off', async () => {
  await b.entry(anna, '2027-02-03', '08:00', '16:00');
  const asked = await enter({ userId: anna });
  expect([asked.status, asked.body.details]).toEqual([409, { times: ['2027-02-03'] }]);
  expect(await stored()).toBe(0);
  expect((await enter({ userId: anna, timesSeen: true })).status).toBe(201);
  expect(await stored()).toBe(1);
});

it('asks the person themselves as well', async () => {
  await b.entry(anna, '2027-02-03', '08:00', '16:00');
  await b.as(anna);
  expect((await enter({})).status).toBe(409);
  expect((await enter({ timesSeen: true })).status).toBe(201);
});

it('does not ask where work and absence go together', async () => {
  await b.entry(anna, '2027-02-03', '08:00', '11:00');
  // ill during the day, and half a day off
  expect((await enter({ userId: anna, type: 'sick', dateFrom: '2027-02-03', dateTo: '2027-02-03' })).status).toBe(201);
  await b.db.query(`delete from zt_absences`);
  expect((await enter({ userId: anna, dateFrom: '2027-02-03', dateTo: '2027-02-03', halfDay: true })).status).toBe(201);
  await b.db.query(`delete from zt_absences`);
  expect((await enter({ userId: anna, dateFrom: '2027-02-04' })).status).toBe(201);
  await b.db.query(`delete from zt_absences`);
  // being on call is no work
  await b.db.query(`update zt_time_entries set type = 'oncall'`);
  expect((await enter({ userId: anna })).status).toBe(201);
});

it('does not ask about what the night run booked from the plan, which goes by itself', async () => {
  const id = await b.entry(anna, '2027-02-03', '08:00', '16:00');
  await b.db.query(`update zt_time_entries set source = 'plan', created_by = null, updated_at = created_at where id = $1`, [id]);
  expect((await enter({ userId: anna })).status).toBe(201);
  expect((await b.db.query(`select 1 from zt_time_entries where deleted_at is null`)).rows).toHaveLength(0);
});

it('names the first shift that needs somebody else', async () => {
  const shift = async (date: string, status = 'published') =>
    (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,$3,'08:00','16:00',30,'office',$4,$5) returning id`, [b.orgId, anna, date, status, boss])).rows[0].id;
  const first = await shift('2027-02-17');
  await shift('2027-02-18');
  await shift('2027-02-19', 'draft');
  const saved = await enter({ userId: anna, type: 'sick', dateFrom: '2027-02-16', dateTo: '2027-02-19' });
  expect(saved.body.replace).toEqual({ count: 2, monday: '2027-02-15', shift: first });
  expect((await enter({ userId: anna, dateFrom: '2027-03-01', dateTo: '2027-03-01' })).body.replace).toBeUndefined();
});
