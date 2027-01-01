import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { PATCH } from '@/app/api/admin/org/route';
import * as shiftsApi from '@/app/api/admin/shifts/route';
import { findingsOf, loadInspection } from '@/lib/inspection';
import { orgRules } from '@/lib/org';
import { checkWeek } from '@/lib/roster';

let b: Bench;
let boss: string;
beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('owner', 'Berta Boss');
  await b.as(boss);
}, 60_000);
afterAll(() => b.db.close());

it('frame and core time are stored for the company, checked, and taken out again', async () => {
  const save = async (rules: object) => (await b.call(PATCH, { method: 'PATCH', body: { rules } })).status;
  const now = async () => {
    const { flexFrame, flexCore } = orgRules(await b.org());
    return { flexFrame, flexCore };
  };
  const both = { flexFrame: { start: '06:00', end: '00:00' }, flexCore: { start: '09:00', end: '15:00', days: [1, 2] } };
  const twice = { ...both, flexCore: { ...both.flexCore, days: [2, 1, 2] } };
  expect(await now()).toEqual({ flexFrame: null, flexCore: null });
  expect(await save(twice)).toBe(200);
  expect(await now()).toEqual(both);
  for (const wrong of [{ flexFrame: { start: '20:00', end: '06:00' } }, { flexFrame: { start: '6', end: '20:00' } }, { flexFrame: { start: '00:00', end: '00:00' } }, { flexFrame: { start: '10:00', end: '20:00' } }, { flexCore: { start: '05:00', end: '15:00', days: [1] } }, { flexCore: { start: '09:00', end: '00:00', days: [1] } }, { flexCore: { start: '09:00', end: '15:00', days: [] } }, { flexCore: { start: '09:00', end: '15:00', days: [8] } }]) expect(await save(wrong), JSON.stringify(wrong)).toBe(400);
  expect(await save({ roundingMinutes: 5 })).toBe(200); // other rules leave them alone
  expect(await now()).toEqual(both);
  expect(await save({ flexFrame: null, flexCore: null })).toBe(200);
  expect(await now()).toEqual({ flexFrame: null, flexCore: null });
});

it('is about hours people choose themselves: a planned shift only shows what is outside the frame, the inspection folder nothing', async () => {
  const gitta = await b.addUser('employee', 'Gitta Gleit', { gleitzeit: true, startDate: '2026-01-01' });
  await b.addUser('employee', 'Fred Fix', { startDate: '2026-01-01' });
  const rules = { flexFrame: { start: '06:00', end: '20:00' }, flexCore: { start: '09:00', end: '15:00', days: [1, 2, 3, 4, 5] } };
  expect((await b.call(PATCH, { method: 'PATCH', body: { rules } })).status).toBe(200);
  const plan = await b.call(shiftsApi.POST, { body: { action: 'upsert', shift: { userId: gitta, date: '2027-02-02', start: '15:00', end: '21:00', breakMinutes: 0, location: 'office' } } });
  expect(plan.status, JSON.stringify(plan.body)).toBe(200);
  const codes = (await checkWeek(b.db, await b.session(boss), '2027-02-01')).flatMap((p) => p.violations.map((v) => v.code));
  expect(codes).toEqual(['FLEX_FRAME']);
  const { rows } = await b.db.query<{ id: string }>(`select id from zt_shifts where user_id = $1`, [gitta]);
  const found = await b.call(shiftsApi.POST, { body: { action: 'candidates', id: rows[0].id } });
  expect(found.status).toBe(200);
  expect(JSON.stringify(found.body)).not.toMatch(/Gleitzeitrahmen|Kernzeit/);

  await b.entry(gitta, '2026-03-02', '10:00', '16:00');
  await b.entry(gitta, '2026-03-03', '08:00', '14:00');
  const folder = await loadInspection(b.db, await b.session(boss), { from: '2026-03', to: '2026-03' }, [gitta]);
  expect(folder.people[0].months[0].summary.violations.filter((v) => v.code === 'FLEX_CORE')).toHaveLength(2);
  expect(findingsOf(folder.people[0]).limits).toEqual([]);
});

it('the hours of the night and of overtime with 100 % are stored, and never empty', async () => {
  const save = async (rules: object) => (await b.call(PATCH, { method: 'PATCH', body: { rules } })).status;
  const now = async () => {
    const { nightStart, nightEnd, overtimeNight } = orgRules(await b.org());
    return [nightStart, nightEnd, overtimeNight];
  };
  expect(await now()).toEqual(['22:00', '06:00', null]);
  expect(await save({ nightStart: '21:00', overtimeNight: { start: '20:00', end: '06:00' } })).toBe(200);
  expect(await now()).toEqual(['21:00', '06:00', { start: '20:00', end: '06:00' }]);
  for (const wrong of [{ nightEnd: '21:00' }, { nightStart: '06:00' }, { overtimeNight: { start: '20:00', end: '20:00' } }, { overtimeNight: { start: '20:00' } }]) expect(await save(wrong), JSON.stringify(wrong)).toBe(400);
  expect(await save({ nightStart: '22:00', overtimeNight: null })).toBe(200);
  expect(await now()).toEqual(['22:00', '06:00', null]);
});

it('the company decides when overtime counts with 100 %', async () => {
  const save = async (rules: object) => (await b.call(PATCH, { method: 'PATCH', body: { rules } })).status;
  const both = async () => ((r) => [r.doubleAtNight, r.doubleOnRestDays])(orgRules(await b.org()));
  expect(await both()).toEqual([true, true]);
  expect(await save({ doubleAtNight: false, doubleOnRestDays: false })).toBe(200);
  expect(await both()).toEqual([false, false]);
  expect(await save({ doubleOnRestDays: 'nein' })).toBe(400);
});
