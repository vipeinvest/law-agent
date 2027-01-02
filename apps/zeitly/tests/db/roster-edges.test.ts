import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as tabletsRoute from '@/app/api/admin/tablets/route';
import * as pinsRoute from '@/app/api/pins/route';
import * as clockRoute from '@/app/api/tablet/clock/route';
import * as pairRoute from '@/app/api/tablet/pair/route';
import { countAbsenceDays } from '@/domain/workday';
import { wageValues } from '@/lib/export/wages';
import { monthLoads } from '@/lib/month-limit';
import { blankUnplanned, workedUnplanned } from '@/lib/open-points';
import { orgRules, userEmployment } from '@/lib/org';
import { evaluateUserMonth } from '@/lib/period';
import { fitsByItself, surroundings } from '@/lib/replacement';
import { getShift } from '@/lib/roster';
import { staffTable } from '@/lib/staff-import';

/** Where the roster, public holidays, days off and what is booked already meet in one week or one day. */
let b: Bench;
let boss: string, mia: string, eva: string; // mia: 10 h a week, at most 40 h a month; eva: 20 h a week; both Mon–Fri by roster
const shift = async (user: string, date: string, start: string, end: string, location = 'office') =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,$3,$4,$5,0,$6,'published') returning id`, [b.orgId, user, date, start, end, location])).rows[0].id;
const halfDay = (date: string) => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, half_day) values ($1,$2,$3,$3,'vacation','approved',true)`, [b.orgId, mia, date]);
const month = async (ym = '2027-02') => ((x) => x.done + x.ahead)((await monthLoads(b.db, await b.org(), [await b.user(mia)], ym)).get(mia)!);
const december = async () => evaluateUserMonth(b.db, await b.org(), await b.user(eva), 2026, 12);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-15T09:00:00Z'); // Monday, 10:00 in Vienna
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  mia = await b.addUser('employee', 'Mia Knapp', { weeklyMinutes: 600, targetMode: 'plan', maxMonthMinutes: 2400, trackingStart: '2027-01-01' }, boss);
  eva = await b.addUser('employee', 'Eva Teil', { weeklyMinutes: 1200, targetMode: 'plan', trackingStart: '2026-12-07', startDate: '2026-12-07', endDate: '2027-01-31' }, boss);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => { vi.useRealTimers(); await b.close(); });
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences', 'zt_time_entries']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.as(boss);
});

// 8 December 2026 is a Tuesday and a public holiday
it('a week without a roster stays one when a holiday is in it', async () => {
  for (const d of ['2026-12-09', '2026-12-10', '2026-12-11']) await b.entry(eva, d, '08:00', '14:00');
  const e = await december();
  expect.soft(workedUnplanned(e)).toEqual(['2026-12-09', '2026-12-10', '2026-12-11']);
  expect.soft(blankUnplanned(e)).toContain('2026-12-07');
});
it('no holiday on top when the roster has all hours of the contract on other days', async () => {
  for (const d of ['2026-12-07', '2026-12-09', '2026-12-10', '2026-12-11']) { await shift(eva, d, '08:00', '13:00'); await b.entry(eva, d, '08:00', '13:00'); }
  const e = await december();
  const on = e.summary.days.find((d) => d.date === '2026-12-08')!;
  expect.soft([on.targetMinutes, on.creditMinutes]).toEqual([0, 0]);
  expect.soft(e.summary.weeks.find((w) => w.isoWeek === '2026-W50')!.targetMinutes).toBe(1200);
  expect.soft(wageValues(e.summary, e.employment).holiday).toBe(1); // only Friday, 25 December
});
it('nor in the month of a marginal employee', async () => {
  await shift(mia, '2027-03-31', '08:00', '18:00'); // the whole week; Monday is Easter Monday
  expect(await month('2027-03')).toBe(600);
});
it('and a colleague with hours left is asked', async () => {
  vi.setSystemTime('2027-01-03T09:00:00Z'); // 6 January, a Wednesday, is a holiday
  for (const d of ['2027-01-04', '2027-01-05', '2027-01-07']) await shift(eva, d, '08:00', '13:00');
  const sh = (await getShift(b.db, b.orgId, await shift(boss, '2027-01-08', '08:00', '13:00')))!; // 15 + 5 = 20 h
  const [org, u] = [await b.org(), await b.user(eva)];
  const fits = fitsByItself(org, u, sh, await surroundings(b.db, org, [u], sh, true));
  vi.setSystemTime('2027-02-15T09:00:00Z');
  expect(fits).toBe(true);
});
it('hours booked earlier on the day do not take the shift out of the month', async () => {
  await shift(mia, '2027-02-15', '14:00', '22:00');
  await b.entry(mia, '2027-02-15', '08:00', '09:00');
  expect(await month()).toBe(60 + 480);
});
it('nor does the first hour of a shift that goes on', async () => {
  await shift(mia, '2027-02-15', '08:00', '18:00');
  await b.entry(mia, '2027-02-15', '08:00', '09:00');
  expect(await month()).toBe(600);
});
it('the search for a stand-in says so', async () => {
  for (const d of ['2027-02-08', '2027-02-09']) await b.entry(mia, d, '08:00', '18:00');
  await shift(mia, '2027-02-15', '14:00', '22:00');
  await b.entry(mia, '2027-02-15', '08:00', '09:00');
  const id = await shift(boss, '2027-02-22', '08:00', '20:00'); // 20 + 1 + 8 + 12 = 41 h
  const { body } = await b.call(shiftsApi.POST, { body: { action: 'candidates', id } });
  const c = body.candidates.find((x: { userId: string }) => x.userId === mia);
  expect(c.reasons.join()).toContain('41:00');
});
it('half a day off on a day with a shift counts once', async () => {
  for (const d of ['2027-02-08', '2027-02-09', '2027-02-10']) await b.entry(mia, d, '08:00', '18:00');
  await shift(mia, '2027-02-16', '08:00', '18:00');
  await halfDay('2027-02-16');
  expect.soft(await month()).toBe(2400);
  const { body } = await b.call(shiftsApi.POST, { body: { action: 'check', monday: '2027-02-15' } });
  expect.soft(body.checks.flatMap((c: any) => c.violations).filter((v: any) => v.code === 'PLAN_MONTH_LIMIT').map((v: any) => v.message)).toEqual([]);
});
it('a list without headings keeps its first person', () => {
  for (const job of ['Objektleiter', 'Teamleitung', 'Teamleiter Küche']) expect.soft(staffTable([['Bert Bauer', job], ['Anna Huber', 'Reinigung'], ['Cem Kaya', 'Reinigung']]).rows.length, job).toBe(3);
});
it('a tablet without a place books the usual one, not the home office of the plan', async () => {
  const made = await b.call(tabletsRoute.POST, { body: { name: 'Eingang' } });
  const { pins } = (await b.call(pinsRoute.POST, { body: { userIds: [mia] } })).body;
  await b.call(pairRoute.POST, { body: { code: made.body.code } });
  await shift(mia, '2027-02-15', '08:00', '18:00', 'remote');
  expect((await b.call(clockRoute.POST, { body: { userId: mia, pin: pins[0].pin, act: { action: 'start' } } })).status).toBe(200);
  expect((await b.db.query(`select location from zt_timers where user_id = $1`, [mia])).rows).toEqual([{ location: 'office' }]);
});
it('a day of vacation costs the same before and after the holiday', async () => {
  const rules = orgRules(await b.org());
  const employment = userEmployment(await b.user(eva), rules);
  const days = (off: string, planned: string[]) => countAbsenceDays({ rules, employment, absences: [{ id: 'a', userId: eva, type: 'vacation', dateFrom: off, dateTo: off, portion: 1, status: 'approved' } as any], from: '2026-12-07', to: '2026-12-13', plannedMinutes: Object.fromEntries(planned.map((d) => [d, 240])) }).vacation;
  const monday = days('2026-12-07', ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
  const friday = days('2026-12-11', ['2026-12-07', '2026-12-09', '2026-12-10', '2026-12-12']);
  expect(monday).toBe(friday);
});
