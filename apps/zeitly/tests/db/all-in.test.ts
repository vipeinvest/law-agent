/** The yearly check of all-in salaries: who sees and enters the amounts, and which hours are held against them. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { DELETE, POST } from '@/app/api/admin/pay-terms/route';
import { GET as own } from '@/app/api/me/export/route';
import { allInYear } from '@/lib/all-in';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let boss: string;
let alma: string;
const TERMS = { from: '2026-09', pay: 5290, base: 4290, divider: 150 };
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-16T09:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Berta Boss', { recordsTime: false });
  alma = await b.addUser('employee', 'Alma Allin', { startDate: '2026-09-01', allIn: true });
  await b.addUser('employee', 'Otto Ohne', { startDate: '2026-09-01' });
  // two hours beyond eight, on the first ten working days of September
  for (const d of ['01', '02', '03', '04', '07', '08', '09', '10', '11', '14']) await b.entry(alma, `2026-09-${d}`, '08:00', '18:30', 30);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
const whole = async (year = 2026) => allInYear(b.db, await b.session(boss), year);
const list = async (year = 2026) => (await whole(year)).people;
const one = async (id: string, year = 2026) => (await list(year)).find((p) => p.userId === id);
const post = async (body: object) => (await b.call(POST, { body: { userId: alma, ...TERMS, ...body } })).status;

it('admins and payroll enter the salary, managers and the person do not', async () => {
  expect((await list()).map((p) => [p.name, p.since, p.missing[0], p.hours.ot50])).toEqual([['Alma Allin', '2026-09', '2026-09', 1200]]);
  for (const id of [await b.addUser('manager', 'Nina Lead'), alma]) {
    await b.as(id);
    expect([401, 403]).toContain(await post({}));
  }
  await b.as(await b.addUser('payroll', 'Lohn Büro'));
  expect(await post({})).toBe(200);
  for (const wrong of [{ base: 6000 }, { divider: 1 }, { from: '2026-13' }, { pay: 0 }]) expect(await post(wrong)).toBe(400);
  expect(await post({ userId: '00000000-0000-4000-8000-000000000000' })).toBe(404);
  const log = (await b.db.query<{ after: unknown }>(`select after from zt_audit_log where action = 'pay_terms.set'`)).rows;
  expect(log.map((r) => r.after)).toEqual([{ from: '2026-09' }]); // no amounts
});

it('counts the months with the contract, the running one included', async () => {
  const p = await one(alma);
  expect(p).toMatchObject({ missing: [], empty: ['2026-10'], room: 3000, worth: 858, over: false, outlook: 0 });
  expect(await one(alma, 2025)).toBeUndefined();
  // all of it is over a year later
  vi.setSystemTime(new Date('2027-01-08T09:00:00Z'));
  expect((await one(alma))!).toMatchObject({ over: true, room: 1000, worth: 858 });
  vi.setSystemTime(new Date('2026-11-16T09:00:00Z'));
});

it('months without any records are no room, and are named', async () => {
  const id = await b.addUser('employee', 'Sepp Später', { startDate: '2024-01-01', allIn: true, gleitzeit: true });
  await b.as(boss);
  expect(await post({ userId: id, from: '2024-01' })).toBe(200);
  expect(await one(id)).toMatchObject({ nothing: true });
  await b.entry(id, '2026-07-06', '08:00', '16:30', 30);
  await b.entry(id, '2026-09-07', '08:00', '16:30', 30);
  expect(await one(id)).toMatchObject({ nothing: false, since: '2026-07', empty: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-08', '2026-10'], room: 4000, missing: [], flex: true });
  expect(await one(id, 2025)).toMatchObject({ nothing: true, room: 0, worth: 0 });
  // locked without a last day
  await b.db.query(`update zt_users set active = false where id = $1`, [id]);
  expect(await one(id)).toMatchObject({ room: 2000, over: true });
});

it('unpaid leave brings no salary', async () => {
  const id = await b.addUser('employee', 'Karin Karenz', { startDate: '2026-01-01', allIn: true });
  await b.entry(id, '2026-01-07', '08:00', '18:30', 30);
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-02-01','2026-12-31','unpaid','approved')`, [b.orgId, id]);
  await b.as(boss);
  expect(await post({ userId: id, from: '2026-01' })).toBe(200);
  expect(await one(id)).toMatchObject({ room: 1000, empty: [], over: true });
});

it('an approved month keeps its contract, whatever is changed afterwards', async () => {
  const add = async (name: string, was: boolean) => {
    const id = await b.addUser('employee', name, { startDate: '2026-09-01', endDate: '2026-09-30', allIn: was });
    for (const d of ['01', '02']) await b.entry(id, `2026-09-${d}`, '08:00', '18:30', 30);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, approved_at) values ($1,$2,2026,9,'approved',now())`, [b.orgId, id]);
    await evaluateUserMonth(b.db, await b.org(), await b.user(id), 2026, 9);
    await b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [id, JSON.stringify({ allIn: !was })]);
    return one(id);
  };
  expect(await add('Erna Eins', true)).toMatchObject({ hours: { ot50: 240 } });
  expect(await add('Zita Zwei', false)).toBeUndefined();
});

it('names who cannot be checked, and salaries that nobody needs any more', async () => {
  await b.addUser('employee', 'Rudi Rolle', { allIn: true, recordsTime: false });
  const id = await b.addUser('employee', 'Fritz Früher', { startDate: '2026-01-01', allIn: true });
  await b.as(boss);
  expect(await post({ userId: id })).toBe(200);
  await b.db.query(`update zt_users set employment = employment || '{"allIn":false}' where id = $1`, [id]);
  const w = await whole();
  expect(w.untimed).toEqual(['Rudi Rolle']);
  expect(w.former.map((p) => [p.name, p.terms.length])).toEqual([['Fritz Früher', 1]]);
});

it('time off and credit paid out are pointed out where overtime stands in the account, too', async () => {
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-10-05','2026-10-06','time_comp','approved')`, [b.orgId, alma]);
  expect(await one(alma)).toMatchObject({ settled: 960, worth: 858 });
  await b.db.query(`delete from zt_absences where user_id = $1`, [alma]);
});

it('hours that are paid to this person all the same are not in the salary', async () => {
  await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ overtimeAccount: { from: '2026-01', overtime: 'pay', extra: 'time', surcharge: 'time', percent50: 50, percent100: 100 } })]);
  expect((await one(alma))!.worth).toBe(858);
  await b.db.query(`update zt_users set employment = employment || '{"overtimeRule":"pay"}' where id = $1`, [alma]);
  expect((await one(alma))!.worth).toBe(0);
  await b.db.query(`update zt_users set employment = employment - 'overtimeRule' where id = $1`, [alma]);
});

it('a contract that becomes all-in later counts from that day', async () => {
  await b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [alma, JSON.stringify({ earlier: [{ until: '2026-11-15', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false }] })]);
  expect(await one(alma)).toMatchObject({ nothing: true });
  await b.entry(alma, '2026-11-16', '08:00', '09:00', 0);
  expect(await one(alma)).toMatchObject({ since: '2026-11', room: 1500, worth: 0 });
  await b.db.query(`update zt_users set employment = employment - 'earlier' where id = $1`, [alma]);
});

it('the person finds the amounts in the own data, and an entry can be taken out', async () => {
  await b.as(alma);
  const r = await b.call(own, { method: 'GET', url: '/api/me/export?format=json' });
  expect((r.body as { all_in_salary: unknown }).all_in_salary).toEqual([TERMS]);
  await b.as(boss);
  expect((await b.call(DELETE, { method: 'DELETE', body: { userId: alma, from: '2026-09' } })).status).toBe(200);
  expect((await one(alma))!.terms).toEqual([]);
});
