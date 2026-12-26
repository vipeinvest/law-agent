import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as absence from '@/app/api/absences/[id]/route';
import { evaluateUserMonth } from '@/lib/period';
import { vacationYear } from '@/lib/vacation';

let b: Bench;
let manager: string;
let u: string;
const book = (body: object) => b.call(absences.POST, { body: { type: 'vacation', ...body } });
const decide = (id: string, status: string) => b.call(absence.PATCH, { method: 'PATCH', params: { id }, body: { status, reason: 'x' } });
/** For newer accounts nobody knows what was open before. */
const longStanding = () => b.db.query(`update zt_users set created_at = '2020-01-01' where id = $1`, [u]);
const account = async (today = '2027-12-31', year = 2027) => vacationYear(b.db, await b.org(), await b.user(u), year, today);

beforeAll(async () => {
  b = await createBench();
  manager = await b.addUser('manager', 'Mia Leitung', { startDate: '2026-01-01' });
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  u = await b.addUser('employee', 'Uwe Urlaub', { startDate: '2019-01-01' }, manager);
  await longStanding();
  await b.as(u);
});

describe('the vacation account', () => {
  it('counts the whole year, requests separately, and says what is left', async () => {
    // 4.–8.1.2027 with Epiphany on Wednesday
    const first = await book({ dateFrom: '2027-01-04', dateTo: '2027-01-08' });
    expect(first.body).toMatchObject({ days: 4, left: 21 });
    expect(await account()).toMatchObject({ taken: 0, ahead: 0, requested: 4, left: 21 });
    await b.as(manager);
    expect((await decide(first.body.absence.id, 'approved')).status).toBe(200);
    expect(await account('2027-01-05')).toMatchObject({ taken: 2, ahead: 2, requested: 0, left: 21 });
    expect(await account('2027-12-01')).toMatchObject({ taken: 4, ahead: 0, left: 21 });
    // the month says the same
    expect((await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 1)).summary.absenceDays.vacation).toBe(4);
  });
  it('an absence over New Year is split between the years', async () => {
    await book({ dateFrom: '2026-12-28', dateTo: '2027-01-05' });
    expect([(await account('2026-12-01', 2026)).requested, (await account('2026-12-01', 2027)).requested]).toEqual([4 - 0.5 * (await eveIsHalf()), 2]);
  });
});
const eveIsHalf = async () => (((await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 12)).summary.days.find((d) => d.date === '2026-12-31')!.holidayFactor ?? 0) > 0 ? 1 : 0);

describe('absences that overlap', () => {
  it('are refused with the day and what is there', async () => {
    expect((await book({ dateFrom: '2027-03-01', dateTo: '2027-03-05' })).status).toBe(201);
    const r = await book({ dateFrom: '2027-03-05', dateTo: '2027-03-08', type: 'time_comp' });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('5.3.2027');
    expect(r.body.error).toContain('Urlaub beantragt');
  });
  it('two halves of a day fit, a third does not', async () => {
    const half = (type: string) => book({ dateFrom: '2027-03-10', dateTo: '2027-03-10', halfDay: true, type });
    expect([(await half('vacation')).status, (await half('time_comp')).status, (await half('training')).status]).toEqual([201, 201, 409]);
  });
  it('sick leave can be reported during vacation and gives the days back', async () => {
    await b.as(manager);
    await book({ userId: u, dateFrom: '2027-04-05', dateTo: '2027-04-16' });
    await b.as(u);
    const sick = await book({ dateFrom: '2027-04-07', dateTo: '2027-04-13', type: 'sick' });
    expect(sick.status).toBe(201);
    expect(await account()).toMatchObject({ taken: 5, sickDays: 5, left: 20 });
    expect((await book({ dateFrom: '2027-04-12', dateTo: '2027-04-12' })).status).toBe(409);
  });
  it('two requests sent at the same time give one', async () => {
    const rs = await Promise.all([1, 2, 3].map(() => book({ dateFrom: '2027-05-03', dateTo: '2027-05-04' })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });
  it('a rejected request does not block the days, and cannot be approved once they are taken', async () => {
    const first = await book({ dateFrom: '2027-06-07', dateTo: '2027-06-08' });
    await b.as(manager);
    await decide(first.body.absence.id, 'rejected');
    await b.as(u);
    expect((await book({ dateFrom: '2027-06-07', dateTo: '2027-06-08' })).status).toBe(201);
    await b.as(manager);
    expect((await decide(first.body.absence.id, 'approved')).status).toBe(409);
  });
});

describe('requests, illness and corrections', () => {
  it('a request can be approved although the person fell ill in between', async () => {
    const v = await book({ dateFrom: '2027-04-05', dateTo: '2027-04-16' });
    for (const [dateFrom, dateTo] of [['2027-04-07', '2027-04-07'], ['2027-04-08', '2027-04-09'], ['2027-04-10', '2027-04-12']]) expect((await book({ dateFrom, dateTo, type: 'sick' })).status).toBe(201);
    await b.as(manager);
    expect((await decide(v.body.absence.id, 'approved')).status).toBe(200);
    expect(await account()).toMatchObject({ taken: 6, sickDays: 4, left: 19 });
  });
  it('a refusal says what the person can do, and the manager can take the entry out', async () => {
    await b.as(manager);
    const v = await book({ dateFrom: '2027-05-10', dateTo: '2027-05-14', userId: u });
    await b.as(u);
    const refused = await book({ dateFrom: '2027-05-12', dateTo: '2027-05-12' });
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining('bitte deine Führungskraft')]);
    await book({ dateFrom: '2027-06-01', dateTo: '2027-06-01', type: 'sick' });
    expect((await book({ dateFrom: '2027-06-01', dateTo: '2027-06-04', type: 'sick' })).body.error).toContain('nur die zusätzlichen Tage');
    await b.as(manager);
    expect((await b.call(absence.DELETE, { method: 'DELETE', params: { id: v.body.absence.id } })).status).toBe(200);
    expect((await book({ dateFrom: '2027-05-10', dateTo: '2027-05-12', userId: u })).body.days).toBe(3);
  });
  it('people without time recording use vacation days as well', async () => {
    u = await b.addUser('employee', 'Oda Ohne', { startDate: '2019-01-01', recordsTime: false }, manager);
    await longStanding();
    await b.as(u);
    expect((await book({ dateFrom: '2027-03-01', dateTo: '2027-03-05' })).body).toMatchObject({ days: 5, left: 20 });
  });
});
