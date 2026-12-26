import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as users from '@/app/api/admin/users/route';
import * as periods from '@/app/api/periods/route';
import type { Employment } from '@/domain/types';
import { extraHours } from '@/lib/extra-hours';
import { evaluateUserMonth } from '@/lib/period';
import { timeOffAccount } from '@/lib/time-off';

let b: Bench;
let owner: string;
const at = (now: string) => vi.setSystemTime(new Date(now));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T09:00:00Z') });
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Chef');
  await b.db.query(`update zt_orgs set settings = settings || $1::jsonb`, [JSON.stringify({ overtimeAccount: { from: '2026-09', overtime: 'pay', extra: 'pay', surcharge: 'time', percent50: 50, percent100: 100 } })]);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

/** 20 hours a week by the roster. */
const person = (name: string, more: Partial<Employment>) => b.addUser('employee', name, { weeklyMinutes: 1200, targetMode: 'plan', trackingStart: more.startDate, ...more }, owner);
/** Shifts of eight hours, planned and worked. */
async function shifts(id: string, days: string[]) {
  for (const d of days) {
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status) values ($1,$2,$3,'08:00','16:30',30,'published')`, [b.orgId, id, d]);
    await b.entry(id, d, '08:00', '16:30', 30);
  }
}
const approve = async (userId: string, month: number) => {
  await b.as(owner);
  expect((await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId, year: 2026, month } })).status).toBe(200);
};

it('the last month of somebody who leaves within a week is the same whenever it is approved', async () => {
  const id = await person('Lea Aus', { startDate: '2026-09-28', endDate: '2026-09-30' });
  await shifts(id, ['2026-09-28', '2026-09-29', '2026-09-30']);
  await approve(id, 9);
  const { summary } = await evaluateUserMonth(b.db, await b.org(), await b.user(id), 2026, 9);
  expect(summary).toMatchObject({ mehrarbeitMinutes: 720, balanceEndMinutes: 0, settlement: { paidExtra: 720 } });
});

it('time off that can be taken does not shrink while a longer week is running', async () => {
  const id = await person('Mia Mitte', { startDate: '2026-10-01', openingBalanceMinutes: 480 });
  await shifts(id, ['2026-10-12', '2026-10-13', '2026-10-14']);
  for (const day of ['2026-10-14', '2026-10-15', '2026-10-19']) {
    at(`${day}T07:00:00Z`);
    expect((await timeOffAccount(b.db, await b.org(), await b.user(id), day))!.left, day).toBe(480);
  }
});

it('the quarter tells which extra hours an approved month did not show', async () => {
  at('2026-10-01T09:00:00Z');
  const id = await person('Tom Teil', { startDate: '2026-09-07' });
  await shifts(id, ['2026-09-07', '2026-09-08', '2026-09-09']);
  await approve(id, 9);
  const quarter = async () => (await extraHours(b.db, await b.session(owner), 2026, 3)).find((p) => p.userId === id)!;
  expect(await quarter()).toMatchObject({ extra: 240, uncounted: 0 });
  await b.db.query(`update zt_periods set snapshot = jsonb_set(snapshot, '{summary,mehrarbeitMinutes}', '0') where user_id = $1`, [id]);
  expect(await quarter()).toMatchObject({ extra: 240, uncounted: 240 });
});

it('somebody whose stored days do not make up the week can still be changed', async () => {
  const id = await person('Alma Alt', { startDate: '2026-10-01', weeklyMinutes: 2310, targetMode: undefined, dailyPattern: { 5: 270 } });
  const employment = { ...(await b.user(id)).employment, earlier: [] } as unknown as Employment;
  await b.as(owner);
  const patch = (change: object) => b.call(users.PATCH, { method: 'PATCH', body: { id, employment: { ...employment, ...change } } });
  expect((await patch({ vacationDaysPerYear: 30 })).status).toBe(200);
  expect((await patch({ weeklyMinutes: 2400 })).status).toBe(400);
});
