import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as vacation from '@/app/api/admin/vacation/route';
import { upcoming } from '@/lib/upcoming';
import { unpaidShare, vacationSwitch, vacationYear } from '@/lib/vacation';

const TODAY = '2026-07-15';
let b: Bench;
let boss: string;
beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Bernd Boss', { recordsTime: false });
  await b.as(boss);
});
afterAll(() => b.close());

/** Three days a week until the end of June, `days` from July on. */
const person = async (name: string, days: number[], more: Record<string, unknown> = {}) =>
  b.addUser('employee', name, { startDate: '2020-01-01', weeklyMinutes: 1800, workDays: days, vacationDaysPerYear: 15, earlier: [{ until: '2026-06-30', weeklyMinutes: 1200, workDays: [1, 3, 5], gleitzeit: false, allIn: false, vacationDaysPerYear: 15 }], ...more });
const off = (u: string, from: string, to: string, status = 'approved') => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'vacation',$5)`, [b.orgId, u, from, to, status]);
const start = async (u: string, days: number, date = '2026-01-01') => expect((await b.call(vacation.POST, { body: { userId: u, kind: 'start', date, days } })).status).toBe(201);
const due = async (u: string, today = TODAY) => vacationSwitch(b.db, await b.org(), await b.user(u), today);
const listed = async (today = TODAY) => (await upcoming(b.db, await b.org(), today)).filter((x) => x.kind === 'workdays').map((x) => [x.name, x.date]);

describe('another number of working days during the year', () => {
  it('says what the days open on the day before are worth afterwards', async () => {
    const u = await person('Bettina Breit', [1, 2, 3, 4]);
    await start(u, 17);
    // Monday and Wednesday before the change, a week of four days after it
    await off(u, '2026-05-04', '2026-05-06');
    await off(u, '2026-05-08', '2026-05-08', 'requested');
    await off(u, '2026-08-03', '2026-08-06');
    expect(await due(u)).toEqual({ from: '2026-07-01', before: 3, after: 4, open: 14, days: 4.67 });
    // not before the day: until then more vacation may be taken
    expect(await due(u, '2026-06-30')).toBeNull();
    expect([await listed(), await listed('2026-09-15')]).toEqual([[['Bettina Breit', '2026-07-01']], []]);
    expect((await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-07-01', days: 4.67, note: 'Umrechnung' } })).status).toBe(201);
    // entered once, asked for no more
    expect([await due(u), await listed()]).toEqual([null, []]);
    expect((await vacationYear(b.db, await b.org(), await b.user(u), 2026, TODAY)).left).toBe(14.67);
  });
  it('also for fewer days, and not where the number is the same, nothing is open or the account starts later', async () => {
    const less = await person('Lena Leicht', [1, 2]);
    await start(less, 15);
    expect(await due(less)).toEqual({ from: '2026-07-01', before: 3, after: 2, open: 15, days: -5 });
    const same = await person('Gabi Gleich', [2, 3, 4]);
    await start(same, 15);
    expect(await due(same)).toBeNull();
    const late = await person('Sina Spaet', [1, 2, 3, 4]);
    await start(late, 12, '2026-07-01');
    expect(await due(late)).toBeNull();
    const unknown = await person('Uli Unbekannt', [1, 2, 3, 4]);
    expect(await due(unknown)).toBeNull();
  });
  it('on 1 January only what came over from the year before', async () => {
    const u = await person('Nora Neujahr', [1, 2, 3, 4], { vacationDaysPerYear: 20, earlier: [{ until: '2026-12-31', weeklyMinutes: 1200, workDays: [1, 3, 5], gleitzeit: false, allIn: false, vacationDaysPerYear: 15 }] });
    await start(u, 6);
    expect(await due(u, '2027-01-10')).toEqual({ from: '2027-01-01', before: 3, after: 4, open: 6, days: 2 });
  });
  it('of somebody who leaves, what falls on the time after the last day is not open', async () => {
    const u = await person('Gitti Geht', [1, 2, 3, 4], { endDate: '2026-09-30' });
    await start(u, 15);
    expect(await due(u)).toEqual({ from: '2026-07-01', before: 3, after: 4, open: 11.22, days: 3.74 });
  });
  it('stays there after New Year until it is done, or somebody says that nothing is to be done', async () => {
    const u = await person('Jana Jahreswechsel', [1, 2, 3, 4], { earlier: [{ until: '2026-11-30', weeklyMinutes: 1200, workDays: [1, 3, 5], gleitzeit: false, allIn: false, vacationDaysPerYear: 15 }] });
    await start(u, 15);
    const open = { from: '2026-12-01', before: 3, after: 4, open: 15, days: 5 };
    expect([await due(u, '2026-12-31'), await due(u, '2027-01-05')]).toEqual([open, open]);
    expect(await listed('2027-01-05')).toContainEqual(['Jana Jahreswechsel', '2026-12-01']);
    expect((await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-12-01', days: 0, note: 'Keine Umrechnung' } })).status).toBe(400);
    expect((await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-12-01', days: 0, note: 'Keine Umrechnung', reason: 'workdays' } })).status).toBe(201);
    expect(await due(u, '2027-01-05')).toBeNull();
  });
});

describe('a long time without pay', () => {
  const unpaid = (u: string, from: string, to: string) => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'unpaid','approved')`, [b.orgId, u, from, to]);
  const share = async (u: string, today = TODAY) => unpaidShare(b.db, await b.org(), await b.user(u), today);
  const plain = (name: string, more: Record<string, unknown> = {}) => b.addUser('employee', name, { startDate: '2020-01-01', ...more });
  it('counts up to the last day of work only', async () => {
    const u = await plain('Karin Karenz', { endDate: '2026-06-30' });
    await start(u, 25);
    await unpaid(u, '2026-03-01', '2027-02-28');
    expect(await share(u)).toEqual({ from: '2026-03-01', to: '2026-06-30', days: -8.36 });
  });
  it('in the first year by the contract, not by what the year brings', async () => {
    await b.db.query(`update zt_orgs set settings = settings || '{"firstYearVacation":"months"}'::jsonb`);
    const u = await plain('Edi Erstjahr', { startDate: '2026-09-01' });
    await b.db.query(`update zt_users set created_at = '2026-09-01' where id = $1`, [u]);
    await unpaid(u, '2026-10-01', '2026-12-31');
    expect(await share(u, '2026-12-15')).toEqual({ from: '2026-10-01', to: '2026-12-31', days: -6.3 });
    await b.db.query(`update zt_orgs set settings = settings - 'firstYearVacation'`);
  });
  it('and other working days at the same time are two things', async () => {
    const u = await person('Zwei Dinge', [1, 2, 3, 4]);
    await start(u, 15);
    await unpaid(u, '2026-07-01', '2026-10-31');
    const [change, pay] = [await due(u), await share(u)];
    expect([change?.days, pay?.from]).toEqual([5, '2026-07-01']);
    await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-07-01', days: pay!.days, note: 'Karenz', reason: 'unpaid' } });
    expect([(await due(u))?.from, await share(u)]).toEqual(['2026-07-01', null]);
    // any other correction afterwards settles neither
    await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-07-10', days: -1, note: 'Auszahlung' } });
    expect((await due(u))?.from).toBe('2026-07-01');
    await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-07-01', days: 5, note: 'Umrechnung', reason: 'workdays' } });
    expect([await due(u), await share(u)]).toEqual([null, null]);
  });
});
