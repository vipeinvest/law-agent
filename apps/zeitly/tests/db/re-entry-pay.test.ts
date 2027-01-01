/** What pays, counts or checks by the contract takes, for an earlier time with the company, the contract of then. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as users from '@/app/api/admin/users/route';
import { POST } from '@/app/api/admin/users/return/route';
import { runRetention } from '@/lib/maintenance';
import * as periods from '@/app/api/periods/route';
import { addDays, isoWeekday } from '@/domain/time';
import { evaluateUserMonth } from '@/lib/period';
import { allInYear } from '@/lib/all-in';
import { crewDay } from '@/lib/crew-day';
import { olderOpenMonths } from '@/lib/open-points';
import { absenceCalendar } from '@/lib/team-absences';
import * as preview from '@/app/api/admin/users/preview/route';
import * as hours from '@/app/api/admin/hours/route';
import * as orgRoute from '@/app/api/admin/org/route';
import * as vacation from '@/app/api/admin/vacation/route';
import { extraHours } from '@/lib/extra-hours';
import { surchargeOf } from '@/lib/departments';
import { leavingOf } from '@/lib/leaving';
import { absenceLength } from '@/lib/vacation';
import { formerStays } from '@/lib/stays';
import { userEmployment } from '@/lib/org';
import { weekKey } from '@/domain/contract';
import { payableUsers } from '@/lib/pay-items';
import { reducedSickPay } from '@/lib/sick-pay';
import { subsidyList } from '@/lib/sick-subsidy';
import { OFFICIAL } from '@/domain/trips';
import { saveTrip } from '@/lib/trips';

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

const set = (e: object) => b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [u, JSON.stringify(e)]);
const sick = (from: string, to: string) => b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'sick',$3,$4,'approved')`, [b.orgId, u, from, to]);
const work = (date: string, start: string, end: string, breakMinutes = 0) =>
  b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, source, created_by) values ($1,$2,$3::date,($3 || ' ' || $4)::timestamp at time zone 'Europe/Vienna',($3 || ' ' || $5)::timestamp at time zone 'Europe/Vienna',$6,'manual',$2)`, [b.orgId, u, date, start, end, breakMinutes]);
const workDays = async (from: string, to: string, start: string, end: string) => {
  for (let d = from; d <= to; d = addDays(d, 1)) if (isoWeekday(d) < 6) await work(d, start, end);
};
const season = async () => {
  for (const m of [1, 2, 3]) await approve(2027, m);
};
const month = async (y: number, m: number) => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), y, m)).summary;
const former = async (today = '2027-05-10') => (await leavingOf(b.db, await b.org(), formerStays(await b.user(u)), today)).map((l) => [l.endDate, l.vacation.days, l.vacation.over]);

it('sick pay that had ended stays reduced in the payroll file', async () => {
  await sick('2027-01-11', '2027-03-31');
  await season();
  const parts = async () => (await reducedSickPay(b.db, await b.org(), 2027, 3)).map((p) => [p.pay, p.from, p.to, p.days]);
  const was = await parts();
  expect(was).toEqual([['half', '2027-03-01', '2027-03-19', 15], ['none', '2027-03-22', '2027-03-31', 7]]);
  expect(await back('2027-06-07')).toEqual([200, null]);
  expect(await parts()).toEqual(was);
  // and the new job has its own right to sick pay
  await sick('2027-06-14', '2027-06-30');
  expect(await reducedSickPay(b.db, await b.org(), 2027, 6)).toEqual([]);
});

it('extra hours settled when somebody left are not open again', async () => {
  await set({ weeklyMinutes: 1200 });
  await workDays('2027-02-22', '2027-03-19', '08:00', '14:00');
  await season();
  const open = async () => (await extraHours(b.db, await b.session(boss), 2027, 1)).map((p) => [p.name, p.open]);
  expect(await open()).toEqual([]);
  expect(await back('2027-06-07')).toEqual([200, null]);
  expect(await open()).toEqual([]);
});

it('asks to open a month that is closed already before somebody starts in it', async () => {
  await season();
  await approve(2027, 4);
  expect(await back('2027-04-12')).toEqual([409, 'April 2027 ist schon freigegeben. Bitte zuerst wieder öffnen, sonst fehlt dort die Arbeitszeit des neuen Vertrags.']);
  expect((await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2027, month: 4, reason: 'Kommt wieder', terms: 'keep' } })).status).toBe(200);
  expect(await back('2027-04-12')).toEqual([200, null]);
  expect((await month(2027, 4)).targetMinutes).toBe(15 * 480);
});

it('a week with both contracts brings extra hours in neither', async () => {
  for (const more of [{}, { targetMode: 'plan' }]) {
    await b.db.query(`delete from zt_time_entries where user_id = $1`, [u]);
    await b.db.query(`delete from zt_periods where user_id = $1`, [u]);
    await set({ weeklyMinutes: 1200, startDate: '2027-01-04', trackingStart: '2027-01-04', endDate: '2027-03-31', stays: null, ...more });
    await workDays('2027-03-29', '2027-04-02', '08:00', '12:00');
    await season();
    expect(await back('2027-04-01')).toEqual([200, null]);
    expect((await month(2027, 4)).mehrarbeitMinutes, JSON.stringify(more)).toBe(0);
  }
});

it('the first day of the new job cannot go back into the one before, and the account goes along with it', async () => {
  await season();
  expect(await back('2027-04-19')).toEqual([200, null]);
  const { stays: _, ...form } = await emp();
  const save = async (e: object) => {
    const r = await b.call(users.PATCH, { body: { id: u, employment: { ...form, ...e } } });
    return [r.status, r.body.error ?? null];
  };
  expect(await save({ startDate: '2027-03-15', trackingStart: '2027-03-15' })).toEqual([400, 'Bis 31.3.2027 lief die frühere Beschäftigung. Der neue Eintritt muss in einem späteren Monat liegen.']);
  expect((await save({ startDate: null }))[0]).toBe(400);
  expect(await save({ startDate: '2027-04-12' })).toEqual([200, null]);
  expect((await emp()).trackingStart).toBe('2027-04-12');
  expect((await month(2027, 4)).targetMinutes).toBe(15 * 480);
});

it('what is booked in the vacation account of one job leaves that of the other alone', async () => {
  await season();
  expect(await back('2027-06-07')).toEqual([200, null]);
  const book = async (x: object) => (await b.call(vacation.POST, { body: { userId: u, note: 'x', ...x } })).status;
  expect(await former()).toEqual([['2027-03-31', 5.96, 0]]);
  expect(await book({ kind: 'correction', date: '2027-07-01', days: 2 })).toBe(201);
  expect(await book({ kind: 'start', date: '2027-06-01', days: 15 })).toBe(201);
  expect(await former()).toEqual([['2027-03-31', 5.96, 0]]);
  // a correction of the earlier account is possible, even with a later start of the new one; not in between
  expect(await book({ kind: 'correction', date: '2027-03-31', days: -1 })).toBe(201);
  expect(await former()).toEqual([['2027-03-31', 4.96, 0]]);
  expect(await book({ kind: 'correction', date: '2027-05-03', days: 1 })).toBe(400);
});

it('two jobs that end in the same year keep the vacation of each', async () => {
  await set({ startDate: '2026-12-01', trackingStart: '2026-12-01', endDate: '2027-04-10' });
  await b.db.query(`update zt_users set created_at = '2026-12-01' where id = $1`, [u]);
  await approve(2026, 12);
  for (const m of [1, 2, 3, 4]) await approve(2027, m);
  expect(await back('2027-06-01')).toEqual([200, null]);
  await set({ endDate: '2027-09-30' });
  vi.setSystemTime(new Date('2027-10-10T08:00:00Z'));
  await b.as(boss);
  for (const m of [6, 7, 8, 9]) await approve(2027, m);
  const was = await former('2027-10-10');
  expect(await back('2027-12-01')).toEqual([200, null]);
  expect(await former('2027-10-10')).toEqual([...was, ['2027-09-30', 8.36, 0]]);
  expect(was).toEqual([['2027-04-10', 8.97, 0]]);
  vi.setSystemTime(new Date('2027-05-10T08:00:00Z'));
});

it('split shifts of then are judged by the rule of the company', async () => {
  const rule = async (splitRestFor: string[]) => expect((await b.call(orgRoute.PATCH, { body: { rules: { splitRestFor } } })).status).toBe(200);
  await rule(['all']);
  await work('2027-02-02', '10:00', '14:00');
  await work('2027-02-02', '18:00', '23:30');
  await work('2027-02-03', '09:00', '15:00');
  await season();
  expect(await back('2027-06-07')).toEqual([200, null]);
  expect((await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2027, month: 2, reason: 'Nachtrag', terms: 'today' } })).status).toBe(200);
  expect((await month(2027, 2)).violations.map((v) => v.code).filter((c) => c === 'SPLIT_REST' || c === 'REST_TOO_SHORT')).toEqual(['SPLIT_REST']);
  // other hours do not write the rule into the contract
  const e = await emp();
  const r = await b.call(hours.POST, { body: { ids: [u], from: '2027-07-01', week: weekKey(userEmployment(await b.user(u))), weeklyMinutes: 1800, workDays: [1, 2, 3, 4, 5], dayHours: null, tell: false } });
  expect([r.status, r.body.error]).toEqual([200, undefined]);
  expect(e.weeklyMinutes).not.toBe((await emp()).weeklyMinutes);
  expect(await emp()).not.toHaveProperty('splitRest');
  await rule([]);
});

it('two earlier jobs keep their balances when the records of the first are deleted in part', async () => {
  await set({ startDate: '2027-11-01', trackingStart: '2027-11-01', endDate: '2028-02-29', openingBalanceMinutes: 600 });
  vi.setSystemTime(new Date('2028-12-10T08:00:00Z'));
  await b.as(boss);
  for (const [y, m] of [[2027, 11], [2027, 12], [2028, 1], [2028, 2]]) await approve(y, m);
  expect(await back('2028-06-01')).toEqual([200, null]);
  await set({ endDate: '2028-08-31' });
  await work('2028-06-05', '08:00', '19:00');
  for (const m of [6, 7, 8]) await approve(2028, m);
  expect(await back('2028-12-01')).toEqual([200, null]);
  const ends = async () => [(await month(2028, 2)).balanceEndMinutes, (await month(2028, 6)).balanceStartMinutes, (await month(2028, 8)).balanceEndMinutes];
  // an opened month is calculated anew
  expect((await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2028, month: 6, reason: 'Nachtrag', terms: 'keep' } })).status).toBe(200);
  const was = await ends();
  expect(was[1]).toBe(0);
  vi.setSystemTime(new Date('2035-01-10T08:00:00Z'));
  await runRetention(b.db, b.orgId, { id: boss, email: null, ip: null });
  expect(await ends()).toEqual(was);
  vi.setSystemTime(new Date('2027-05-10T08:00:00Z'));
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});

it('the all-in check takes the contract of then', async () => {
  await set({ allIn: true });
  await b.db.query(`insert into zt_pay_terms (org_id, user_id, valid_from, pay, base, divider) values ($1,$2,'2027-01-01',4000,3000,173)`, [b.orgId, u]);
  await workDays('2027-02-01', '2027-02-26', '08:00', '18:30');
  await season();
  const value = async () => ((p) => ({ ...p, terms: p.terms.map(({ part }) => part) }))((await allInYear(b.db, await b.session(boss), 2027)).people.find((p) => p.userId === u)!);
  const was = await value();
  expect(await back('2027-06-07')).toEqual([200, null]);
  await set({ weeklyMinutes: 1200, allIn: false });
  const now = await value();
  expect(now.terms).toEqual(was.terms);
  expect(now).toMatchObject({ worth: was.worth });
});

it('the subsidy for sick pay begins anew with the new job', async () => {
  await sick('2027-01-11', '2027-03-31');
  await season();
  expect(await back('2027-06-07')).toEqual([200, null]);
  await sick('2027-07-01', '2027-08-20');
  const list = await subsidyList(b.db, await b.org(), '2027-09-10', u);
  expect(list.cases.map((c) => [c.from, c.subsidy])).toEqual([['2027-01-11', 42], ['2027-07-01', 41]]);
});

it('a trip of then can still be entered, and the pay of then still has an item', async () => {
  await season();
  expect(await back('2027-06-07')).toEqual([200, null]);
  const org = await b.org();
  const people = { user: await b.user(u), org: { ...org, settings: { ...org.settings, trips: { ...OFFICIAL, on: true } } }, sessionId: 'x' };
  const trip = (date: string) => saveTrip(b.db as never, people as never, { id: u, email: null, ip: null }, { date, origin: 'Linz', destination: 'Wels', roundTrip: false, purpose: 'Kunde', vehicle: 'car', km: 30, passengers: 0, odometer: null } as never);
  vi.setSystemTime(new Date('2027-06-20T08:00:00Z'));
  await expect(trip('2027-03-20')).resolves.toBeTruthy();
  await expect(trip('2027-05-03')).rejects.toThrow('keinen Vertrag');
  vi.setSystemTime(new Date('2027-05-10T08:00:00Z'));
  const s = await b.session(boss);
  const paid = async (m: number) => (await payableUsers(b.db, s, 2027, m)).some((x) => x.id === u);
  expect([await paid(3), await paid(4), await paid(6)]).toEqual([true, false, true]);
});

it('the day, the documents and the open months of then know the contract of then', async () => {
  await season();
  expect(await back('2027-06-07')).toEqual([200, null]);
  vi.setSystemTime(new Date('2027-06-20T08:00:00Z'));
  await b.as(boss);
  const s = await b.session(boss);
  const there = async (date: string) => (await crewDay(b.db, s, date)).people.some((p) => p.id === u);
  expect([await there('2027-03-15'), await there('2027-05-03'), await there('2027-06-08')]).toEqual([true, false, true]);
  const calendar = async (m: number, day: number) => (await absenceCalendar(b.db, s, 2027, m)).rows.find((r) => r.user.id === u)!.cells[day - 1].free;
  expect([await calendar(3, 15), await calendar(6, 8)]).toEqual([false, false]);
  await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2027, month: 2, reason: 'Nachtrag', terms: 'keep' } });
  expect((await olderOpenMonths(b.db, s, [await b.user(u)], 2027, 6)).map((x) => x.months)).toEqual([[[2027, 2]]]);
  // the preview of a change calculates with all of it
  const { stays: _, ...form } = await emp();
  const r = await b.call(preview.POST, { body: { id: u, employment: form } });
  expect([r.status, r.body.after, r.body.waiting]).toEqual([200, r.body.before, []]);
  vi.setSystemTime(new Date('2027-05-10T08:00:00Z'));
});

it('the vacation of the time before outlives the deletion of its first year', async () => {
  await set({ startDate: '2027-09-01', trackingStart: '2027-09-01', endDate: '2028-10-31' });
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation','2027-10-04','2027-10-08','approved')`, [b.orgId, u]);
  vi.setSystemTime(new Date('2029-02-10T08:00:00Z'));
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
  await b.as(boss);
  for (const [y, m] of [9, 10, 11, 12].map((m) => [2027, m]).concat(Array.from({ length: 10 }, (_, i) => [2028, i + 1]))) await approve(y, m);
  expect(await back('2029-01-08')).toEqual([200, null]);
  const was = await former('2029-02-10');
  expect(was[0][1]).toBeGreaterThan(20);
  vi.setSystemTime(new Date('2035-01-10T08:00:00Z'));
  await runRetention(b.db, b.orgId, { id: boss, email: null, ip: null });
  expect((await emp()).stays).toHaveLength(1);
  expect(await former('2035-01-10')).toEqual(was);
  vi.setSystemTime(new Date('2027-05-10T08:00:00Z'));
});

it('a month of the new job says nothing about the last day of the one before', async () => {
  await season();
  expect(await back('2027-04-12')).toEqual([200, null]);
  await approve(2027, 4);
  const [then] = await leavingOf(b.db, await b.org(), formerStays(await b.user(u)), '2027-05-10');
  expect([then.endDate, then.otherEnd]).toEqual(['2027-03-31', []]);
});

it('a public holiday paid in the job before takes no hours from the new one', async () => {
  await set({ weeklyMinutes: 1200 });
  await b.db.query(`update zt_orgs set settings = settings || '{"holidayPayFrom":"2027-01"}' where id = $1`, [b.orgId]);
  await work('2027-03-29', '08:00', '12:00');
  await season();
  expect(await back('2027-04-01')).toEqual([200, null]);
  await workDays('2027-04-01', '2027-04-02', '08:00', '15:00');
  const extra = (await month(2027, 4)).mehrarbeitMinutes;
  await b.db.query(`update zt_orgs set settings = settings - 'holidayPayFrom' where id = $1`, [b.orgId]);
  // twice seven hours on days of four
  expect(extra).toBe(360);
});

it('the vacation of a season over New Year outlives the deletion of its first year', async () => {
  await set({ startDate: '2027-11-01', trackingStart: '2027-11-01', endDate: '2028-02-29' });
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation','2027-11-08','2027-11-12','approved')`, [b.orgId, u]);
  vi.setSystemTime(new Date('2028-05-10T08:00:00Z'));
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
  await b.as(boss);
  for (const [y, m] of [[2027, 11], [2027, 12], [2028, 1], [2028, 2]]) await approve(y, m);
  expect(await back('2028-06-01')).toEqual([200, null]);
  expect(await former('2028-05-10')).toEqual([['2028-02-29', 3.27, 0]]);
  vi.setSystemTime(new Date('2035-01-10T08:00:00Z'));
  await runRetention(b.db, b.orgId, { id: boss, email: null, ip: null });
  expect(await former('2035-01-10')).toEqual([['2028-02-29', 3.27, 0]]);
  vi.setSystemTime(new Date('2027-05-10T08:00:00Z'));
});

it('a salary that covered overtime in the job before is still needed', async () => {
  await set({ allIn: true });
  await b.db.query(`insert into zt_pay_terms (org_id, user_id, valid_from, pay, base, divider) values ($1,$2,'2027-01-01',4000,3000,173)`, [b.orgId, u]);
  await season();
  expect(await back('2027-06-07')).toEqual([200, null]);
  await set({ allIn: false });
  for (const m of [1, 2, 3]) expect((await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2027, month: m, reason: 'Nachtrag', terms: 'today' } })).status).toBe(200);
  const year = async (y: number) => ((r) => [r.people.some((p) => p.userId === u), r.former.some((p) => p.userId === u)])(await allInYear(b.db, await b.session(boss), y));
  expect([await year(2027), await year(2028)]).toEqual([[true, false], [false, false]]);
});

it('an absence of then is as long as it was', async () => {
  await season();
  const row = { user_id: u, type: 'vacation', date_from: '2027-02-08', date_to: '2027-02-12', half_day: false, minutes: null, status: 'requested' } as never;
  const length = async () => absenceLength(b.db, await b.org(), await b.user(u), row);
  expect(await length()).toBe(5);
  expect(await back('2027-06-07')).toEqual([200, null]);
  expect(await length()).toBe(5);
});

it('labour costs of then follow the salary of then', async () => {
  await season();
  expect(await back('2027-06-07')).toEqual([200, null]);
  const org = await b.org();
  const sundays = { ...org, settings: { ...org.settings, allowances: [{ id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff', label: 'Sonntag', code: '', kind: 'work', place: null, days: 'sunday', unit: 'h', amount: null, percent: 100, minMinutes: 0, departmentId: null, from: '2020-01' }] } };
  const piece = (date: string) => ({ date, location: 'office' as const, breakMinutes: 0, startAt: `${date}T08:00:00.000Z`, endAt: `${date}T12:00:00.000Z` });
  const cost = async () => ((u2) => ['2027-02-07', '2027-06-13'].map((d) => surchargeOf(sundays as never, [2027])(u2, piece(d) as never)))(await b.user(u));
  expect(await cost()).toEqual([240, 240]);
  await set({ allIn: true });
  expect(await cost()).toEqual([240, 0]);
});

it('the preview of another first day is what will be saved', async () => {
  await season();
  expect(await back('2027-04-19')).toEqual([200, null]);
  const { stays: _, ...form } = await emp();
  const employment = { ...form, startDate: '2027-04-12' };
  const after = (await b.call(preview.POST, { body: { id: u, employment } })).body.after;
  expect((await b.call(users.PATCH, { body: { id: u, employment } })).status).toBe(200);
  expect((await b.call(preview.POST, { body: { id: u, employment: (({ stays: _s, ...x }) => x)(await emp()) } })).body.before).toBe(after);
});
