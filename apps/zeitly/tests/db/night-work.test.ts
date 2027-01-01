/** Whoever works in 48 nights of a year may have a free health check: who that is, from the clock and the roster. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { addDays, localDateTimeToInstant } from '@/domain/time';
import { hasNightWork, nightWork } from '@/lib/night-work';

let b: Bench;
let id: Record<string, string>;
const TODAY = '2026-12-10';
beforeAll(async () => {
  b = await createBench();
  await b.addUser('owner', 'Berta Boss');
  id = { nora: await b.addUser('employee', 'Nora Nacht', { birthDate: '1970-05-01' }), otto: await b.addUser('employee', 'Otto Oft'), tina: await b.addUser('employee', 'Tina Tag') };
});
afterAll(() => b.close());

const list = async () => (await nightWork(b.db, await b.org(), TODAY)).map((p) => [p.name, p.before, p.now, p.planned, p.entitled, p.yearly]);
const nights = async (user: string, first: string, n: number) => {
  for (let i = 0; i < n; i++) {
    const date = addDays(first, i);
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, source, created_by) values ($1, $2, $3, $4, $5, 30, 'manual', $2)`, [b.orgId, user, date, localDateTimeToInstant(date, '22:00', 'Europe/Vienna'), localDateTimeToInstant(addDays(date, 1), '06:00', 'Europe/Vienna')]);
  }
};
const shifts = (user: string, first: string, n: number, status: string) =>
  b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status) select $1, $2, d::date, '22:00', '06:00', 30, $5 from generate_series($3::date, $3::date + $4::int - 1, '1 day') d`, [b.orgId, user, first, n, status]);

it('nobody works at night', async () => {
  await b.entry(id.tina, '2026-12-01', '14:00', '23:30');
  expect([await hasNightWork(b.db, await b.org(), TODAY), await list()]).toEqual([false, []]);
});
it('counts the nights of this year and the last one, and those of the roster ahead', async () => {
  await nights(id.nora, '2025-02-01', 48);
  await nights(id.otto, '2026-10-01', 40);
  expect(await hasNightWork(b.db, await b.org(), TODAY)).toBe(true);
  expect(await list()).toEqual([
    ['Nora Nacht', 48, 0, 0, 'now', true],
    ['Otto Oft', 0, 40, 0, null, false],
  ]);
  await shifts(id.otto, '2026-12-09', 9, 'published'); // the one of yesterday is over
  await shifts(id.nora, '2026-12-11', 3, 'draft');
  expect(await list()).toEqual([
    ['Nora Nacht', 48, 0, 0, 'now', true],
    ['Otto Oft', 0, 40, 8, 'planned', false],
  ]);
});
it('a shift during an absence does not count, nor one that is clocked already, and the night of New Year belongs to the old one', async () => {
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1, $2, 'vacation', '2026-12-17', '2026-12-17', 'approved')`, [b.orgId, id.otto]);
  await nights(id.otto, TODAY, 1);
  expect((await list())[1]).toEqual(['Otto Oft', 0, 41, 6, null, false]);
  await nights(id.otto, '2026-12-31', 1);
  expect((await nightWork(b.db, await b.org(), '2027-01-05')).map((p) => [p.name, p.before, p.now])).toEqual([['Otto Oft', 42, 0]]);
});
it('without people who have left', async () => {
  await b.db.query(`update zt_users set active = false where id = $1`, [id.nora]);
  expect((await list()).map((p) => p[0])).toEqual(['Otto Oft']);
});
