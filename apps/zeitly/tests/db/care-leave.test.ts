import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as decide from '@/app/api/absences/[id]/route';
import { careLeaveText } from '@/lib/format';
import { careLeave } from '@/lib/vacation';

let b: Bench;
let manager: string;
let u: string;
const ask = async (dateFrom: string, dateTo = dateFrom, more: object = {}) => {
  await b.as(u);
  const r = await b.call(absences.POST, { body: { type: 'care_leave', dateFrom, dateTo, ...more } });
  expect([r.status, r.body.error]).toEqual([201, undefined]);
  return (await b.db.query<{ id: string }>(`select id from zt_absences where user_id = $1 order by created_at desc limit 1`, [u])).rows[0].id;
};
const count = async (day: string) => careLeave(b.db, await b.org(), await b.user(u), day);

beforeAll(async () => {
  b = await createBench();
  manager = await b.addUser('manager', 'Mia Leitung');
});
afterAll(async () => b.close());
beforeEach(async () => {
  u = await b.addUser('employee', 'Paul Pflege', { startDate: '2024-03-15' }, manager);
});

describe('care leave', () => {
  it('counts by the working year, requests included, holidays and weekends left out', async () => {
    await ask('2027-03-11', '2027-03-16'); // Thu–Tue over the change of the working year
    await ask('2027-05-05', '2027-05-07'); // Thursday 6 May is Ascension Day
    await ask('2027-09-01', '2027-09-01', { halfDay: true });
    expect(await count('2027-03-14')).toEqual({ from: '2026-03-15', to: '2027-03-14', days: 2, week: 5 });
    expect(await count('2027-03-15')).toEqual({ from: '2027-03-15', to: '2028-03-14', days: 4.5, week: 5 });
  });

  it('refused requests do not count', async () => {
    const id = await ask('2027-04-05', '2027-04-09');
    expect((await count('2027-04-05')).days).toBe(5);
    await b.as(manager);
    const r = await b.call(decide.PATCH, { method: 'PATCH', body: { status: 'rejected', reason: 'x' }, params: { id } });
    expect([r.status, r.body.error]).toEqual([200, undefined]);
    expect((await count('2027-04-05')).days).toBe(0);
  });

  it('a week is as long as the contract says', async () => {
    u = await b.addUser('employee', 'Tina Teilzeit', { startDate: '2024-03-15', weeklyMinutes: 1200, workDays: [1, 2, 3] }, manager);
    await ask('2027-04-05', '2027-04-11');
    expect(await count('2027-04-05')).toMatchObject({ days: 3, week: 3 });
  });

  it('says when the first week is used up', () => {
    const c = { from: '2027-03-15', week: 5 };
    expect(careLeaveText({ ...c, days: 2 })).toBe('Pflegefreistellung im Arbeitsjahr ab 15.3.2027: 2 von 5 Tagen.');
    expect(careLeaveText({ ...c, days: 5 })).toContain('Eine weitere Woche gibt es nur, wenn ein Kind unter 12 Jahren neuerlich krank wird');
  });
});
