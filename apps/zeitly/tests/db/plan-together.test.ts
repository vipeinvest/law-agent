import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shifts from '@/app/api/admin/shifts/route';

/** A plan of several weeks: one shift for several people, and the weeks after this one that nobody knows of yet. */
let b: Bench;
let nina: string, anna: string, bert: string, foreign: string;
const MON = '2027-02-01';
const post = (body: object) => b.call(shifts.POST, { body });
const create = (more: object = {}) => post({ action: 'upsert', shift: { userId: anna, date: MON, start: '08:00', end: '14:00', breakMinutes: 0, ...more } });
const plan = async () =>
  (await b.db.query<{ x: string }>(`select u.name || ' ' || to_char(s.date, 'MM-DD') || ' ' || s.start_time as x from zt_shifts s join zt_users u on u.id = s.user_id where s.deleted_at is null order by 1`)).rows.map((r) => r.x);

beforeAll(async () => {
  b = await createBench();
  const boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung', { startDate: '2026-01-01' });
  anna = await b.addUser('employee', 'Anna', { startDate: '2026-01-01' }, nina);
  bert = await b.addUser('employee', 'Bert', { startDate: '2026-01-01' }, nina);
  foreign = await b.addUser('employee', 'Fritz', { startDate: '2026-01-01' }, boss);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.db.query(`delete from zt_shifts`);
  await b.as(nina);
});

it('plans several people on several days at once, nobody twice', async () => {
  expect((await create({ people: [bert, anna, bert], also: ['2027-02-03'] })).status).toBe(200);
  expect(await plan()).toEqual(['Anna 02-01 08:00', 'Anna 02-03 08:00', 'Bert 02-01 08:00', 'Bert 02-03 08:00']);
  // both parts of a split day as well
  await b.db.query(`delete from zt_shifts`);
  expect((await create({ people: [bert], second: { start: '17:00', end: '20:00', breakMinutes: 0 } })).status).toBe(200);
  expect(await plan()).toEqual(['Anna 02-01 08:00', 'Anna 02-01 17:00', 'Bert 02-01 08:00', 'Bert 02-01 17:00']);
});

it('is all or nothing: not with somebody of another team, not over a closed month', async () => {
  expect((await create({ people: [bert, foreign] })).status).toBe(404);
  await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2027,2,'approved')`, [b.orgId, bert]);
  const closed = await create({ people: [bert] });
  expect([closed.status, closed.body.error]).toEqual([409, expect.stringMatching(/^Bert: Februar 2027/)]);
  expect(await plan()).toEqual([]);
  await b.db.query(`delete from zt_periods`);
});

it('a shift that exists stays with one person', async () => {
  const id = (await create()).body.shift.id;
  expect((await create({ id, people: [bert], start: '09:00' })).status).toBe(200);
  expect(await plan()).toEqual(['Anna 02-01 09:00']);
});

it('names the weeks after this one that are still to be published', async () => {
  await create({ also: ['2027-02-09', '2027-02-11', '2027-02-22'] });
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,'2027-03-01','08:00','12:00',0,'office','draft',$2)`, [b.orgId, foreign]);
  // taken over from another team: only an admin can publish that
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, published, created_by) values ($1,$2,'2027-03-08','08:00','12:00',0,'office','draft',$3,$2)`, [b.orgId, anna, JSON.stringify({ userId: foreign, date: '2027-03-08', start: '08:00', end: '12:00', breakMinutes: 0, location: 'office' })]);
  const publish = async (monday: string) => (await post({ action: 'publish', monday, force: true, notify: false })).body;
  expect(await publish(MON)).toMatchObject({ published: 1, later: ['2027-02-08', '2027-02-22'] });
  expect(await publish('2027-02-08')).toMatchObject({ published: 2, later: ['2027-02-22'] });
  expect(await publish('2027-02-22')).toMatchObject({ published: 1, later: [] });
});
