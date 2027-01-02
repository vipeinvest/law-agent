import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { changeFrom } from '@/domain/contract';
import { monthOvertime } from '@/lib/month-overtime';
import { approvePeriod } from '@/lib/periods';

/** Overtime in euros: the same before and after the month is approved, and by the contract of that month. */
let b: Bench;
let boss: string;
const cost = async () => monthOvertime(b.db, await b.session(boss), 2026, 11, { percent50: 50, percent100: 100 });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-20T09:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin', { recordsTime: false });
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

it('stays the same when the month is approved and the person leaves', async () => {
  const u = await b.addUser('employee', 'Otto Überstunde', { startDate: '2026-01-01', hourlyCost: 30 }, boss);
  await b.entry(u, '2026-11-02', '08:00', '20:00', 60);
  const before = await cost();
  expect(before.minutes).toBeGreaterThan(0);
  expect(before).toMatchObject({ base: (before.minutes / 60) * 30, surcharge: (before.minutes / 60) * 15, unrated: 0 });
  await approvePeriod(b.db, await b.session(boss), { id: boss, email: null }, u, 2026, 11);
  expect(await cost()).toEqual(before);
  await b.db.query(`update zt_users set active = false, employment = employment || '{"endDate":"2026-11-30"}' where id = $1`, [u]);
  expect(await cost()).toEqual(before);
  await b.db.query(`delete from zt_time_entries where user_id = $1`, [u]);
  await b.db.query(`delete from zt_periods where user_id = $1`, [u]);
});

it('goes by the contract of the month, not by the one of today', async () => {
  const add = async (name: string, then: boolean) => {
    const id = await b.addUser('employee', name, { startDate: '2026-01-01', hourlyCost: 30 }, boss);
    const now = (await b.user(id)).employment as Parameters<typeof changeFrom>[0];
    await b.db.query(`update zt_users set employment = $2 where id = $1`, [id, JSON.stringify(changeFrom({ ...now, allIn: then }, { ...now, allIn: !then }, '2026-12-01'))]);
    await b.entry(id, '2026-11-02', '08:00', '20:00', 60);
    return id;
  };
  const was = await add('Ada Allin', true);
  expect((await cost()).minutes).toBe(0);
  await b.db.query(`delete from zt_time_entries where user_id = $1`, [was]);
  await add('Bodo Jetzt', false);
  expect((await cost()).minutes).toBeGreaterThan(0);
});
