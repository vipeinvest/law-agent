import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import { POST } from '@/app/api/admin/fixed-days/route';
import { fixedDays } from '@/lib/fixed-days';

/** Contracts with fixed days count those, so whoever always works by the roster has the wrong hours to do. */
let b: Bench;
let boss: string, giulia: string, omar: string;
const MON = '2027-01-11';
const shift = (user: string, ...dates: string[]) => Promise.all(dates.map((d) => b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,$3,'16:00','23:00',30,'office','draft')`, [b.orgId, user, d])));
const named = async (monday = MON) => (await fixedDays(b.db, (await b.session(boss))!, monday)).map((p) => [p.name, p.days, p.why]);
const follow = async (...ids: string[]) => {
  await b.as(boss);
  return b.call(POST, { body: { monday: MON, ids } });
};
const contract = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], trackingStart: '2027-01-02' };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-01-02T09:00:00Z');
  b = await createBench();
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
  boss = await b.addUser('owner', 'Enzo Ricci', { recordsTime: false });
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences', 'zt_time_entries']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.db.query(`update zt_users set active = false where org_id = $1 and id <> $2`, [b.orgId, boss]);
  giulia = await b.addUser('employee', 'Giulia Ricci', contract);
  omar = await b.addUser('employee', 'Omar Said', contract);
});

it('names who has fixed days in the contract and others in the plan', async () => {
  await shift(giulia, '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16');
  await shift(omar, '2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15');
  expect(await named()).toEqual([['Giulia Ricci', 'Mo–Fr', null]]);
});

it('not for an extra shift, a day that was moved once, a day off, or who has no fixed days', async () => {
  await shift(giulia, '2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16');
  await shift(omar, '2027-01-05', '2027-01-07', '2027-01-08', '2027-01-12', '2027-01-16');
  const plan = await b.addUser('employee', 'Paula Plan', { ...contract, targetMode: 'plan' });
  const flexible = await b.addUser('employee', 'Flora Frei', { ...contract, gleitzeit: true });
  const ill = await b.addUser('employee', 'Ida Krank', contract);
  for (const id of [plan, flexible]) await shift(id, '2027-01-16');
  await shift(ill, '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16');
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation','2027-01-11','2027-01-11','approved')`, [b.orgId, ill]);
  expect(await named()).toEqual([]);
});

it('takes the hours to do from the plan, from the start of the time account where nothing is booked yet', async () => {
  await shift(giulia, '2027-01-12', '2027-01-16');
  await shift(omar, '2027-01-12', '2027-01-16');
  await b.entry(omar, '2027-01-04', '08:00', '16:00');
  const r = await follow(giulia, omar);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body).toEqual({ changed: 2 });
  const emp = async (id: string) => (await b.user(id)).employment;
  expect(await emp(giulia)).toMatchObject({ targetMode: 'plan', weeklyMinutes: 2400, vacationDaysPerYear: 25 });
  expect((await emp(giulia))!.earlier?.at(-1)?.until).toBe('2027-01-01');
  // what Omar has worked already still counts by the days of the contract
  expect((await emp(omar))!.earlier).toEqual([expect.objectContaining({ until: '2027-01-10', workDays: [1, 2, 3, 4, 5] })]);
  expect((await emp(omar))!.earlier![0].targetMode ?? 'contract').toBe('contract');
  expect(await named()).toEqual([]);
  expect((await b.db.query(`select count(*)::int as n from zt_audit_log where action = 'user.update' and entity_id = any($1)`, [[giulia, omar]])).rows[0]).toEqual({ n: 2 });
});

it('changes nobody when one of them cannot be changed, and is for admins', async () => {
  await shift(giulia, '2027-01-12', '2027-01-16');
  await shift(omar, '2027-01-12', '2027-01-16');
  await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2027,1,'submitted')`, [b.orgId, omar]);
  expect(await named()).toEqual([['Giulia Ricci', 'Mo–Fr', null], ['Omar Said', 'Mo–Fr', 'Monat schon eingereicht oder freigegeben']]);
  expect((await follow(giulia, omar)).status).toBe(409);
  expect((await b.user(giulia)).employment?.targetMode ?? 'contract').toBe('contract');
  const lead = await b.addUser('manager', 'Lena Leitung', { recordsTime: false });
  await b.as(lead);
  expect((await b.call(POST, { body: { monday: MON, ids: [giulia] } })).status).toBe(401);
});
