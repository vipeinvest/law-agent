/** The yearly check of all-in salaries: who sees and enters the amounts, and which hours are held against them. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { DELETE, POST } from '@/app/api/admin/pay-terms/route';
import { GET as own } from '@/app/api/me/export/route';
import { allInYear } from '@/lib/all-in';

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
const list = async (year = 2026) => allInYear(b.db, await b.session(boss), year);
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
  const [p] = await list();
  expect(p).toMatchObject({ missing: [], room: 4000, worth: 858, over: false, outlook: 0 });
  expect(await list(2025)).toEqual([]);
  // all of it is over a year later
  vi.setSystemTime(new Date('2027-01-08T09:00:00Z'));
  expect((await list())[0]).toMatchObject({ over: true, room: 4000, worth: 858 });
  vi.setSystemTime(new Date('2026-11-16T09:00:00Z'));
});

it('months without any records are no room, and are named', async () => {
  const id = await b.addUser('employee', 'Sepp Später', { startDate: '2024-01-01', allIn: true, gleitzeit: true });
  await b.entry(id, '2026-10-05', '08:00', '16:30', 30);
  await b.as(boss);
  expect(await post({ userId: id, from: '2026-01' })).toBe(200);
  const of = async (year: number) => (await list(year)).find((p) => p.userId === id);
  expect(await of(2026)).toMatchObject({ since: '2026-01', recordedFrom: '2026-10', room: 3000, missing: [], flex: true });
  expect(await of(2025)).toMatchObject({ recordedFrom: null, room: 0, worth: 0 });
  await b.db.query(`update zt_users set deleted_at = now() where id = $1`, [id]);
});

it('hours that are paid to this person all the same are not in the salary', async () => {
  await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ overtimeAccount: { from: '2026-01', overtime: 'pay', extra: 'time', surcharge: 'time', percent50: 50, percent100: 100 } })]);
  expect((await list())[0].worth).toBe(858);
  await b.db.query(`update zt_users set employment = employment || '{"overtimeRule":"pay"}' where id = $1`, [alma]);
  expect((await list())[0].worth).toBe(0);
  await b.db.query(`update zt_users set employment = employment - 'overtimeRule' where id = $1`, [alma]);
});

it('a contract that becomes all-in later counts from that day', async () => {
  await b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [alma, JSON.stringify({ earlier: [{ until: '2026-11-15', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false }] })]);
  expect((await list())[0]).toMatchObject({ since: '2026-11', room: 1500, worth: 0 });
  await b.db.query(`update zt_users set employment = employment - 'earlier' where id = $1`, [alma]);
});

it('the person finds the amounts in the own data, and an entry can be taken out', async () => {
  await b.as(alma);
  const r = await b.call(own, { method: 'GET', url: '/api/me/export?format=json' });
  expect((r.body as { all_in_salary: unknown }).all_in_salary).toEqual([TERMS]);
  await b.as(boss);
  expect((await b.call(DELETE, { method: 'DELETE', body: { userId: alma, from: '2026-09' } })).status).toBe(200);
  expect((await list())[0].terms).toEqual([]);
});
