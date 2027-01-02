/** The free Saturday of shops, in the plan and when somebody is looked for. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as orgRoute from '@/app/api/admin/org/route';
import * as shiftsApi from '@/app/api/admin/shifts/route';
import { checkWeek } from '@/lib/roster';

const SAID = 'Am Samstag davor nach 13 Uhr gearbeitet: Dieser Samstag ist laut Kollektivvertrag frei.';
let b: Bench;
let boss: string, eva: string, tom: string;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T05:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Berta Boss');
  eva = await b.addUser('employee', 'Eva Verkauf', { targetMode: 'plan' });
  tom = await b.addUser('employee', 'Tom Verkauf', { targetMode: 'plan' });
  await b.as(boss);
  expect((await b.call(orgRoute.PATCH, { body: { rules: { freeSaturday: true, weekendWork: true } } })).status).toBe(200);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`delete from zt_shifts where org_id = $1`, [b.orgId]);
});
const shift = async (user: string, date: string, start: string, end: string) =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,$3,$4,$5,0,'office','published',$6) returning id`, [b.orgId, user, date, start, end, boss])).rows[0].id;
const said = async (monday: string) => (await checkWeek(b.db, await b.session(boss), monday)).flatMap((c) => c.violations.filter((v) => v.code === 'FREE_SATURDAY').map((v) => [c.userName, v.date, v.message]));

it('the plan names a Saturday that should be free', async () => {
  await shift(eva, '2027-02-06', '12:00', '18:00');
  await shift(eva, '2027-02-13', '09:00', '13:00');
  await shift(tom, '2027-02-06', '08:00', '13:00');
  await shift(tom, '2027-02-13', '12:00', '18:00');
  expect(await said('2027-02-01')).toEqual([]);
  expect(await said('2027-02-08')).toEqual([['Eva Verkauf', '2027-02-13', SAID]]);
  await b.db.query(`update zt_users set employment = employment || '{"everySaturday":true}' where id = $1`, [eva]);
  expect(await said('2027-02-08')).toEqual([]);
  await b.db.query(`update zt_users set employment = employment - 'everySaturday' where id = $1`, [eva]);
});

it('whoever looks for a stand-in reads it, for the Saturday before and after', async () => {
  const about = async (id: string) => {
    const r = await b.call(shiftsApi.POST, { body: { action: 'candidates', id } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return JSON.stringify(r.body.candidates.find((c: { userId: string }) => c.userId === eva));
  };
  await shift(eva, '2027-02-13', '12:00', '18:00');
  expect(await about(await shift(tom, '2027-02-20', '09:00', '13:00'))).toContain('Dieser Samstag ist laut Kollektivvertrag frei');
  // the work itself may be done, but then the Saturday that is planned already would have to be free
  expect(await about(await shift(tom, '2027-02-06', '12:00', '18:00'))).toContain('Der Samstag danach wäre dann laut Kollektivvertrag frei, ist aber schon geplant.');
  expect(await about(await shift(tom, '2027-02-06', '08:00', '12:00'))).not.toContain('Kollektivvertrag');
  // also when that one is in the next month
  await shift(eva, '2027-07-03', '12:00', '18:00');
  expect(await about(await shift(tom, '2027-06-26', '12:00', '18:00'))).toContain('Der Samstag danach wäre dann');
});
