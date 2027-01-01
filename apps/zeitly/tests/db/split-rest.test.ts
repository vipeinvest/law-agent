/** Split shifts in the kitchen: the setting of the company reaches the month of everybody in that department. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as orgRoute from '@/app/api/admin/org/route';
import { DEFAULT_EMPLOYMENT } from '@/domain/types';
import { addDays } from '@/domain/time';
import { evaluateMonth } from '@/lib/period';

let b: Bench;
let boss: string, koch: string, kitchen: string;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T05:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Berta Boss');
  koch = await b.addUser('employee', 'Karl Koch', { ...DEFAULT_EMPLOYMENT, startDate: '2026-01-01', trackingStart: '2026-10-01' });
  kitchen = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1, 'Küche') returning id`, [b.orgId])).rows[0].id;
  await b.db.query(`update zt_users set department_id = $2 where id = $1`, [koch, kitchen]);
  const book = (date: string, start: string, end: string) =>
    b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, source, created_by) values ($1,$2,$3,$4,$5,0,'manual',$2)`, [b.orgId, koch, date, `${date}T${start}:00+01:00`, `${date}T${end}:00+01:00`]);
  for (const date of ['2026-11-29', '2026-11-30']) {
    await book(date, '09:00', '14:00');
    await book(date, '18:00', '23:30');
  }
  // eleven hours of rest and no more for weeks
  await book('2026-12-01', '10:30', '21:00');
  for (let d = '2026-12-02'; d <= '2026-12-19'; d = addDays(d, 1)) await book(d, '08:00', '21:00');
  await b.as(boss);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

const november = async () =>
  (await evaluateMonth(b.db, await b.org(), await b.user(koch), 2026, 11, 0, null)).violations.filter((v) => ['REST_TOO_SHORT', 'SPLIT_REST'].includes(v.code)).map((v) => [v.date, v.code, v.minutes]);

it('is for the departments that the company names, and looks for what makes up for it beyond the next week', async () => {
  const save = async (splitRestFor: string[]) => (await b.call(orgRoute.PATCH, { method: 'PATCH', body: { rules: { splitRestFor } } })).status;
  expect(await november()).toEqual([['2026-11-30', 'REST_TOO_SHORT', 90]]);
  expect(await save(['Küche'])).toBe(400);
  expect(await save([kitchen])).toBe(200);
  expect(await november()).toEqual([['2026-11-30', 'SPLIT_REST', 90]]);
  // one evening off is enough
  await b.db.query(`delete from zt_time_entries where date = '2026-12-15'`);
  expect(await november()).toEqual([]);
  expect(await save([])).toBe(200);
  expect(await november()).toEqual([['2026-11-30', 'REST_TOO_SHORT', 90]]);
});
