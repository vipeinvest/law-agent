import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as shifts from '@/app/api/admin/shifts/route';
import type { UnderPlanned } from '@/lib/under-planned';

/** Whoever has hours agreed in the contract collects minus hours when the plan holds fewer; better seen before it is published. */
let b: Bench;
let nina: string, eva: string;
const MON = '2027-02-15';
const day = (n: number) => `2027-02-${15 + n}`;
const shift = async (user: string, date: string, start = '08:00', end = '16:30', status = 'draft') => b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,$3,$4,$5,30,'office',$6)`, [b.orgId, user, date, start, end, status]);
const post = async (body: object) => {
  await b.as(nina);
  const r = await b.call(shifts.POST, { body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const under = async (): Promise<Array<[string, number, number]>> => ((await post({ action: 'check', monday: MON })).under as UnderPlanned[]).map((u) => [u.name, u.planned / 60, u.target / 60]);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-03T09:00:00Z');
  b = await createBench();
  nina = await b.addUser('manager', 'Nina Leitung');
  eva = await b.addUser('employee', 'Eva Frei', { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5] }, nina);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
});

describe('fewer hours in the plan than agreed', () => {
  it('are named for people with agreed hours, also for who has no shift in this week', async () => {
    await shift(eva, day(0));
    expect(await under()).toEqual([['Eva Frei', 8, 20]]);
    await b.db.query(`update zt_shifts set date = '2027-02-08'`);
    await shift(eva, '2027-02-02');
    expect(await under()).toEqual([['Eva Frei', 0, 20]]);
  });
  it('not for somebody who helped out once, where others work by the plan', async () => {
    const paula = await b.addUser('employee', 'Paula Planmäßig', { weeklyMinutes: 480, workDays: [1] }, nina);
    for (const d of ['2027-02-01', '2027-02-08', MON]) await shift(paula, d, '08:00', '16:30');
    await shift(eva, '2027-02-13');
    expect(await under()).toEqual([]);
    await shift(eva, day(1));
    expect(await under()).toEqual([['Eva Frei', 8, 20]]);
    await b.db.query(`update zt_users set active = false where id = $1`, [paula]);
  });
  it('not for who is never in the plan, works by the plan, or is short by less than an hour', async () => {
    expect(await under()).toEqual([]);
    await shift(eva, day(0), '08:00', '18:30');
    await shift(eva, day(1), '08:00', '18:00');
    expect(await under()).toEqual([]); // 19.5 of 20
    const byPlan = await b.addUser('employee', 'Paul Plan', { weeklyMinutes: 1200, targetMode: 'plan' }, nina);
    await shift(byPlan, day(0));
    expect(await under()).toEqual([]);
    await b.db.query(`update zt_users set active = false where id = $1`, [byPlan]);
  });
  it('days off, holidays and days before the first one are not missing', async () => {
    await shift(eva, day(0));
    await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation',$3,$4,'approved')`, [b.orgId, eva, day(2), day(4)]);
    expect(await under()).toEqual([]); // Monday and Tuesday are left with 4 hours each
    await shift(eva, day(3));
    await b.db.query(`update zt_shifts set start_time = '14:00' where date = $1`, [day(0)]);
    expect(await under()).toEqual([['Eva Frei', 2, 8]]); // the shift on a day off does not take place
    await b.db.query(`delete from zt_shifts where date = $1`, [day(3)]);
    await b.db.query(`update zt_shifts set start_time = '08:00'`);
    await b.db.query(`update zt_absences set status = 'requested'`);
    expect(await under()).toEqual([['Eva Frei', 8, 20]]);
    await b.db.query(`update zt_absences set status = 'approved', half_day = true, date_to = date_from`);
    expect(await under()).toEqual([['Eva Frei', 8, 18]]);
    await b.db.query(`delete from zt_absences`);
    await b.db.query(`update zt_users set employment = employment || '{"startDate":"2027-02-17"}' where id = $1`, [eva]);
    expect(await under()).toEqual([['Eva Frei', 8, 12]]);
    await b.db.query(`update zt_users set employment = employment - 'startDate' where id = $1`, [eva]);
    // Easter Monday 2027 is 29 March
    await shift(eva, '2027-03-23');
    await shift(eva, '2027-03-30');
    expect(((await post({ action: 'check', monday: '2027-03-29' })).under as UnderPlanned[]).map((u) => [u.planned / 60, u.target / 60])).toEqual([[8, 16]]);
    // work on a holiday fills the account only where it is not paid
    await shift(eva, '2027-03-29');
    const easter = async () => ((await post({ action: 'check', monday: '2027-03-29' })).under as UnderPlanned[]).map((u) => [u.planned / 60, u.target / 60]);
    expect(await easter()).toEqual([]);
    await b.db.query(`update zt_orgs set settings = settings || '{"holidayPayFrom":"2027-01"}' where id = $1`, [b.orgId]);
    expect(await easter()).toEqual([[8, 16]]);
    await b.db.query(`update zt_orgs set settings = settings - 'holidayPayFrom' where id = $1`, [b.orgId]);
  });
  it('are said again when the week is published, and never stop it', async () => {
    await shift(eva, day(0));
    const r = await post({ action: 'publish', monday: MON });
    expect(r).toMatchObject({ stopped: false, published: 1, under: [{ name: 'Eva Frei', planned: 480, target: 1200 }] });
  });
});
