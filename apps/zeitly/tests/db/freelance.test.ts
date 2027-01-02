import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as returnApi from '@/app/api/admin/users/return/route';
import * as usersApi from '@/app/api/admin/users/route';
import { previewCompanyHoliday } from '@/lib/company-holiday';
import { evaluateUserMonth } from '@/lib/period';
import { absenceCalendar } from '@/lib/team-absences';
import { vacationYear } from '@/lib/vacation';

/** A free contract around the month: vacation that was agreed, the roster, the change of a contract. */
let b: Bench;
let boss: string;
let free: string;
const contract = { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 10, openingBalanceMinutes: 0, allIn: false, startDate: '2026-01-01' };
const away = (from: string, to: string) => b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation',$3,$4,'approved')`, [b.orgId, free, from, to]);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-01-25T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Robert Adler');
  free = await b.addUser('employee', 'Frida Frei', { ...contract, freelance: true });
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences', 'zt_time_entries']) await b.db.query(`delete from ${t}`);
});

it('agreed vacation is taken from what was agreed', async () => {
  await away('2027-01-11', '2027-01-15');
  expect(await vacationYear(b.db, await b.org(), await b.user(free), 2027, '2027-01-25')).toMatchObject({ taken: 5 });
  const day = (await absenceCalendar(b.db, await b.session(boss), 2027, 1)).days.find((d) => d.date === '2027-01-12');
  expect(day?.away).toBe(1);
  const closed = await previewCompanyHoliday(b.db, await b.session(boss), { from: '2027-02-01', to: '2027-02-05' } as never);
  expect(closed.find((p) => p.id === free)).toMatchObject({ days: 5 });
});
it('open shifts go to somebody with a free contract up to the agreed hours', async () => {
  await b.as(boss);
  const post = async (body: object) => (await b.call(shiftsApi.POST, { body })).body;
  await post({ action: 'open', shift: { date: '2027-02-01', start: '08:00', end: '12:00', breakMinutes: 0, location: 'office' } });
  const id = (await b.db.query<{ id: string }>(`select id from zt_shifts where user_id is null`)).rows[0].id;
  expect((await post({ action: 'fill_who', monday: '2027-02-01' })).people.find((p: { userId: string }) => p.userId === free)).toMatchObject({ left: 1200 });
  expect(await post({ action: 'fill', id, userIds: [free] })).toMatchObject({ userId: free });
});
it('an employment does not turn into a free contract from a day on: it ends, and a new one begins', async () => {
  const eva = await b.addUser('employee', 'Eva Fest', { ...contract, weeklyMinutes: 2400 });
  for (const d of ['2026-12-01', '2026-12-02']) await b.entry(eva, d, '07:00', '17:00');
  const december = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(eva), 2026, 12)).summary;
  const before = await december();
  await b.as(boss);
  const { weeklyMinutes, workDays } = { ...contract, weeklyMinutes: 2400 };
  const patch = (employment: object) => b.call(usersApi.PATCH, { method: 'PATCH', body: { id: eva, employment } });
  const terms = { weeklyMinutes, workDays, gleitzeit: false, allIn: false, vacationDaysPerYear: 10, until: '2027-01-31' };
  const r = await patch({ ...contract, weeklyMinutes: 0, freelance: true, earlier: [terms] });
  expect([r.status, r.body.error]).toEqual([400, expect.stringMatching(/Austritt zum Monatsletzten .*ab dem Ersten/)]);
  expect(await december()).toMatchObject({ targetMinutes: before.targetMinutes, overtimeMinutes: before.overtimeMinutes });
  // an earlier change does not help either
  await b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [eva, JSON.stringify({ earlier: [{ ...terms, until: '2026-12-31' }] })]);
  expect((await patch({ ...contract, weeklyMinutes: 0, freelance: true, earlier: [{ ...terms, until: '2026-12-31' }] })).status).toBe(400);
  await b.db.query(`update zt_users set employment = employment - 'earlier' where id = $1`, [eva]);
  // entered wrongly from the start
  expect((await patch({ ...contract, freelance: true })).status).toBe(200);
});
it('whoever changes in the middle of a month is told how it works', async () => {
  const ina = await b.addUser('employee', 'Ina Wechsel', { ...contract, weeklyMinutes: 2400, startDate: '2027-01-01', endDate: '2027-01-15' });
  await b.as(boss);
  const r = await b.call(returnApi.POST, { body: { id: ina, from: '2027-01-16' } });
  expect([r.status, r.body.error]).toEqual([409, expect.stringContaining('zum Monatsletzten')]);
});
