import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as usersApi from '@/app/api/admin/users/route';
import { monthLoads } from '@/lib/month-limit';
import { getOrgById } from '@/lib/org';
import { getUser } from '@/lib/repo';
import type { Candidate } from '@/lib/replacement';

/** Somebody below the earnings limit may only work so many hours a month: the plan, the search for a stand-in and the team page know how many. */
let b: Bench;
let boss: string, mia: string, tom: string;
const MON = '2027-02-15';
const shift = async (user: string, date: string, start: string, end: string, status: 'published' | 'draft' = 'published') =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,$3,$4,$5,0,'office',$6,$7) returning id`, [b.orgId, user, date, start, end, status, boss])).rows[0].id;
const worked = (user: string, date: string, start: string, end: string) => b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source) values ($1,$2,$3,$4,$5,0,'work','office','manual')`, [b.orgId, user, date, `${date}T${start}:00Z`, `${date}T${end}:00Z`]);
const load = async (month = '2027-02') => (await monthLoads(b.db, (await getOrgById(b.db, b.orgId))!, [(await getUser(b.db, b.orgId, mia))!], month)).get(mia);
const check = async (monday = MON) => {
  const r = await b.call(shiftsApi.POST, { body: { action: 'check', monday } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.checks as Array<{ userId: string; violations: Array<{ code: string; severity: string; message: string }> }>).find((c) => c.userId === mia)?.violations.filter((v) => v.code === 'PLAN_MONTH_LIMIT') ?? [];
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-15T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  mia = await b.addUser('employee', 'Mia Knapp', { weeklyMinutes: 600, targetMode: 'plan', maxMonthMinutes: 2400, trackingStart: '2027-01-01' }, boss);
  tom = await b.addUser('employee', 'Tom Voll', {}, boss);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences', 'zt_time_entries', 'zt_periods']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.as(boss);
});

describe('the hours of a month', () => {
  it('are what is worked and what is still planned, each once', async () => {
    await shift(mia, '2027-02-08', '08:00', '18:00');
    await worked(mia, '2027-02-08', '07:00', '19:00'); // 12 hours instead of 10
    await shift(mia, '2027-02-16', '08:00', '18:00');
    await shift(mia, '2027-02-17', '08:00', '13:00', 'draft');
    await shift(mia, '2027-03-01', '08:00', '18:00');
    expect(await load()).toEqual({ done: 720, ahead: 900, limit: 2400 });
    // the two hours of Easter Monday are paid
    expect(await load('2027-03')).toEqual({ done: 120, ahead: 600, limit: 2400 });
  });
  it('count paid days off, and nothing twice for them', async () => {
    await shift(mia, '2027-02-16', '08:00', '18:00');
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, half_day) values ($1,$2,'2027-02-16','2027-02-16','vacation','approved',false)`, [b.orgId, mia]);
    expect(await load()).toEqual({ done: 600, ahead: 0, limit: 2400 });
  });
  it('are not looked at without a limit', async () => {
    expect((await monthLoads(b.db, (await getOrgById(b.db, b.orgId))!, [(await getUser(b.db, b.orgId, tom))!], '2027-02')).size).toBe(0);
  });
});

describe('over the limit', () => {
  it('the plan says so before it is published, and is silent up to the last minute of it', async () => {
    await worked(mia, '2027-02-08', '07:00', '17:00');
    await worked(mia, '2027-02-09', '07:00', '17:00');
    await shift(mia, '2027-02-16', '08:00', '18:00', 'draft');
    await shift(mia, '2027-02-17', '08:00', '18:00', 'draft');
    expect(await check()).toEqual([]);
    await shift(mia, '2027-02-18', '08:00', '11:30', 'draft');
    const [v, ...more] = await check();
    expect(more).toEqual([]);
    expect(v).toMatchObject({ severity: 'warn', message: expect.stringContaining('43:30') });
    expect(v.message).toContain('40:00');
  });
  it('whoever would get there by taking a shift is asked about it, not put first', async () => {
    await worked(mia, '2027-02-08', '07:00', '17:00');
    await worked(mia, '2027-02-09', '07:00', '17:00');
    await worked(mia, '2027-02-10', '07:00', '17:00');
    const id = await shift(tom, '2027-02-18', '08:00', '18:00');
    const of = async (sh: string) => ((await b.call(shiftsApi.POST, { body: { action: 'candidates', id: sh } })).body.candidates as Candidate[]).find((c) => c.userId === mia)!;
    expect((await of(id)).fit).toBe('ok');
    await shift(mia, '2027-02-22', '08:00', '10:00');
    const c = await of(id);
    expect([c.fit, c.reasons.join()]).toEqual(['ask', expect.stringContaining('42:00')]);
  });
  it('is set in the contract, in whole minutes, and taken away again', async () => {
    const employment = (await getUser(b.db, b.orgId, mia))!.employment;
    const set = async (maxMonthMinutes: number | null) => (await b.call(usersApi.PATCH, { body: { id: mia, employment: { ...employment, recordMode: 'full', gleitzeit: false, allIn: false, workDays: [1, 2, 3, 4, 5], vacationDaysPerYear: 25, openingBalanceMinutes: 0, maxMonthMinutes } } })).status;
    expect([await set(0), await set(50000)]).toEqual([400, 400]);
    expect(await set(null)).toBe(200);
    expect(await load()).toBeUndefined();
    expect(await set(2400)).toBe(200);
    expect(await load()).toMatchObject({ limit: 2400 });
  });
});
