/** Somebody comes back for another season: the time before stays as it was closed, and the new one starts from nothing. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as users from '@/app/api/admin/users/route';
import { POST } from '@/app/api/admin/users/return/route';
import { runRetention } from '@/lib/maintenance';
import * as periods from '@/app/api/periods/route';
import { evaluateUserMonth } from '@/lib/period';
import { formerStays } from '@/lib/stays';
import { leavingIn, leavingOf } from '@/lib/leaving';
import { vacationYears } from '@/lib/vacation';

let b: Bench;
let boss: string, lead: string, u: string;
const emp = async () => (await b.user(u)).employment!;
const back = async (from: string, id = u) => {
  const r = await b.call(POST, { body: { id, from } });
  return [r.status, r.body.error ?? null];
};
const approve = async (year: number, month: number) => {
  const r = await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: u, year, month, force: true, note: 'geprüft' } });
  expect([r.status, r.body.error]).toEqual([200, undefined]);
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-05-10T08:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Berta Boss');
  lead = await b.addUser('manager', 'Lena Leitung');
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`delete from zt_users where id <> all($1::uuid[])`, [[boss, lead]]);
  u = await b.addUser('employee', 'Sina Saison', { startDate: '2027-01-04', trackingStart: '2027-01-04', endDate: '2027-03-31', vacationDaysPerYear: 25, openingBalanceMinutes: 120 }, lead);
  await b.db.query(`update zt_users set active = false, created_at = '2027-01-04' where id = $1`, [u]);
  await b.as(boss);
});

it('keeps the closed months, and begins again without balance and vacation of before', async () => {
  for (const m of [1, 2, 3]) await approve(2027, m);
  const march = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 3);
  expect(await back('2027-06-07')).toEqual([200, null]);
  expect((await b.user(u)).active).toBe(true);
  expect(await emp()).toMatchObject({ startDate: '2027-06-07', trackingStart: '2027-06-07', endDate: null, openingBalanceMinutes: 0 });
  expect((await emp()).stays).toEqual([expect.objectContaining({ startDate: '2027-01-04', endDate: '2027-03-31', openingBalanceMinutes: 120 })]);
  expect((await emp()).stays![0]).not.toHaveProperty('hourlyCost');
  const after = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 3);
  expect([after.period?.status, after.summary.balanceEndMinutes, after.summary.targetMinutes]).toEqual(['approved', march.summary.balanceEndMinutes, march.summary.targetMinutes]);
  expect((await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 6)).summary.balanceStartMinutes).toBe(0);
  expect((await vacationYears(b.db, await b.org(), [await b.user(u)], 2027, '2027-06-08')).get(u)).toMatchObject({ unknown: false, taken: 0, left: 25 });
  const log = (await b.db.query<{ after: { employment: object } }>(`select after from zt_audit_log where action = 'user.return'`)).rows;
  expect(log[0].after.employment).toMatchObject({ startDate: '2027-06-07' });
  // saving the form afterwards does not lose the time before, whatever the form sends
  const { stays, ...form } = await emp();
  expect((await b.call(users.PATCH, { body: { id: u, employment: { ...form, endDate: '2027-10-31' } } })).status).toBe(200);
  expect((await emp()).stays).toEqual(stays);
});

it('still knows what was open at the end of the time before', async () => {
  const off = (from: string, to: string) => b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation',$3,$4,'approved')`, [b.orgId, u, from, to]);
  await off('2027-02-01', '2027-02-02');
  for (const m of [1, 2, 3]) await approve(2027, m);
  const figures = async () => (await leavingOf(b.db, await b.org(), formerStays(await b.user(u)), '2027-05-10')).map((l) => [l.endDate, l.vacation.days, l.balanceMinutes, l.otherEnd.length]);
  const march = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 3);
  expect(await figures()).toEqual([]);
  expect(await back('2027-06-07')).toEqual([200, null]);
  // 25 × 87/365 less the two days taken; what comes later changes nothing
  await off('2027-08-02', '2027-08-06');
  expect(await figures()).toEqual([['2027-03-31', 3.96, march.summary.balanceEndMinutes, 0]]);
  expect((await vacationYears(b.db, await b.org(), [await b.user(u)], 2027, '2027-05-10')).get(u)).toMatchObject({ taken: 0, ahead: 5, left: 20 });
  // the export of March names them as somebody who left
  expect((await leavingIn(b.db, await b.org(), [await b.user(u)], 2027, 3, '2027-05-10')).map((l) => l.endDate)).toEqual(['2027-03-31']);
  expect(await leavingIn(b.db, await b.org(), [await b.user(u)], 2027, 6, '2027-05-10')).toEqual([]);
});

it('calculates a month of the time before with the contract of then, also when it is opened again', async () => {
  for (const m of [1, 2, 3]) await approve(2027, m);
  const was = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 2);
  expect(await back('2027-06-07')).toEqual([200, null]);
  for (const terms of ['keep', 'today']) {
    expect((await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2027, month: 2, reason: 'Nachtrag', terms } })).status).toBe(200);
    const now = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 2);
    expect([terms, now.summary.targetMinutes, now.summary.balanceStartMinutes, now.summary.balanceEndMinutes]).toEqual([terms, was.summary.targetMinutes, was.summary.balanceStartMinutes, was.summary.balanceEndMinutes]);
    await approve(2027, 2);
  }
  // eight hours more in February move the end of the time before, and not the account of the new one
  await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2027, month: 2, reason: 'Nachtrag', terms: 'keep' } });
  await b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, break_minutes, source, created_by) values ($1,$2,'2027-02-03',480,0,'manual',$2)`, [b.orgId, u]);
  const [then] = await leavingOf(b.db, await b.org(), formerStays(await b.user(u)), '2027-05-10');
  const march = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 3);
  expect(then.balanceMinutes).toBe(march.summary.balanceEndMinutes + 480);
  expect((await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 6)).summary.balanceStartMinutes).toBe(0);
  expect((await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 4)).summary).toMatchObject({ targetMinutes: 0, balanceStartMinutes: 0 });
});

it('is deleted with its records once they have been kept long enough', async () => {
  for (const m of [1, 2, 3]) await approve(2027, m);
  expect(await back('2027-06-07')).toEqual([200, null]);
  await b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, break_minutes, source, created_by) values ($1,$2,'2027-02-03',480,0,'manual',$2)`, [b.orgId, u]);
  const balance = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2035, 1)).summary.balanceStartMinutes;
  const was = await balance();
  vi.setSystemTime(new Date('2035-01-10T08:00:00Z'));
  await runRetention(b.db, b.orgId, { id: boss, email: null, ip: null });
  vi.setSystemTime(new Date('2027-05-10T08:00:00Z'));
  expect((await emp()).stays).toEqual([]);
  expect(await balance()).toBe(was);
});

it('settles the days in the old contract', async () => {
  await b.db.query(`insert into zt_contract_dates (org_id, user_id, kind, due, remind_on) values ($1,$2,'fixed_term','2027-03-31','2027-02-17')`, [b.orgId, u]);
  for (const m of [1, 2, 3]) await approve(2027, m);
  expect(await back('2027-06-07')).toEqual([200, null]);
  expect((await b.db.query(`select done_at is not null as done from zt_contract_dates where user_id = $1`, [u])).rows).toEqual([{ done: true }]);
});

it('says what is missing first', async () => {
  expect(await back('2027-06-07')).toEqual([409, 'Bitte zuerst Jänner 2027, Februar 2027 und März 2027 freigeben. Danach bleibt die Zeit davor, wie sie ist.']);
  for (const m of [1, 2, 3]) await approve(2027, m);
  expect((await back('2027-03-31'))[0]).toBe(400);
  await b.db.query(`update zt_users set employment = employment || '{"endDate":"2027-03-12"}' where id = $1`, [u]);
  expect((await back('2027-03-29'))[1]).toContain('im selben Monat');
  await b.db.query(`update zt_users set employment = employment || '{"endDate":null}' where id = $1`, [u]);
  expect((await back('2027-06-07'))[1]).toContain('kein Austritt');
});

it('is for admins', async () => {
  for (const who of [lead, u]) {
    await b.as(who);
    expect([401, 403]).toContain((await back('2027-06-07'))[0]);
  }
});
