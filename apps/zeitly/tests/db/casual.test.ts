import ExcelJS from 'exceljs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as casualApi from '@/app/api/admin/casual/route';
import { casualWork, openCasual } from '@/lib/casual';
import { localDateTimeToInstant } from '@/domain/time';
import { evaluateOrgMonth } from '@/lib/export/common';
import { payrollFiles } from '@/lib/export/payroll-files';

/** People hired day by day have to be registered with the health insurance before each day of work (§ 33 ASVG). */
let b: Bench;
let boss: string, lead: string, office: string, mia: string, tom: string;
const shift = (user: string, date: string, start = '16:00', end = '22:00', status: 'published' | 'draft' = 'published') =>
  b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,$3,$4,$5,0,'office',$6,$7)`, [b.orgId, user, date, start, end, status, boss]);
const worked = (user: string, date: string, from = '15:00', to = '21:00') =>
  b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source) values ($1,$2,$3,$4,$5,0,'work','office','timer')`, [b.orgId, user, date, `${date}T${from}:00Z`, `${date}T${to}:00Z`]);
const open = async (who = boss) => (await openCasual(b.db, await b.session(who))).map((x) => [x.name, x.date, x.state, x.start]);
const tell = (action: 'done' | 'undo', ...days: Array<[string, string]>) => b.call(casualApi.POST, { body: { action, days: days.map(([userId, date]) => ({ userId, date })) } });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-10T07:00:00Z'); // a Wednesday
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  lead = await b.addUser('manager', 'Karl Leiter', {}, boss);
  office = await b.addUser('payroll', 'Lena Lohn');
  mia = await b.addUser('employee', 'Mia Knapp', { weeklyMinutes: 0, targetMode: 'plan', casual: true, trackingStart: '2027-01-01' }, lead);
  tom = await b.addUser('employee', 'Tom Fix', { trackingStart: '2027-01-01' }, boss);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences', 'zt_time_entries', 'zt_periods', 'zt_timers', 'zt_casual_days', 'zt_audit_log']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.as(boss);
});

describe('days to register', () => {
  it('are the published shifts of people hired by the day, two weeks ahead', async () => {
    await shift(mia, '2027-02-12');
    await shift(mia, '2027-02-12', '10:00', '12:00'); // one registration for the day
    await shift(mia, '2027-02-13', '16:00', '22:00', 'draft'); // may still change
    await shift(mia, '2027-02-25');
    await shift(tom, '2027-02-12');
    expect(await open()).toEqual([['Mia Knapp', '2027-02-12', 'open', '10:00']]);
  });
  it('are days on which somebody has worked already, with or without a shift', async () => {
    await worked(mia, '2027-02-08');
    await shift(mia, '2027-02-09'); // did not come, or the times are missing
    await worked(mia, '2027-01-20'); // long ago
    expect(await open()).toEqual([['Mia Knapp', '2027-02-08', 'late', '16:00']]);
  });
  it('are one for an evening that goes on after midnight, also at the clock', async () => {
    await worked(mia, '2027-02-08', '14:00', '23:30');
    await worked(mia, '2027-02-09', '00:00', '01:00'); // the way home, from 1:00
    await worked(mia, '2027-02-09', '17:00', '23:00');
    await b.db.query(`insert into zt_timers (org_id, user_id, started_at, type, location) values ($1,$2,'2027-02-09T23:15:00Z','work','office')`, [b.orgId, mia]);
    expect(await open()).toEqual([['Mia Knapp', '2027-02-08', 'late', '15:00'], ['Mia Knapp', '2027-02-09', 'late', '18:00']]);
  });
  it('know who is at the clock without a shift', async () => {
    await b.db.query(`insert into zt_timers (org_id, user_id, started_at, type, location) values ($1,$2,'2027-02-10T06:30:00Z','work','office')`, [b.orgId, mia]);
    expect(await open()).toEqual([['Mia Knapp', '2027-02-10', 'late', '07:30']]);
  });
  it('do not name the evening of a day that is off when the work only begins after midnight', async () => {
    await shift(mia, '2027-02-12', '17:00', '22:00');
    await shift(mia, '2027-02-13', '00:00', '06:00');
    expect(await open()).toEqual([['Mia Knapp', '2027-02-12', 'open', '17:00']]);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, half_day) values ($1,$2,'2027-02-12','2027-02-12','sick','approved',false)`, [b.orgId, mia]);
    expect(await open()).toEqual([['Mia Knapp', '2027-02-13', 'open', '00:00']]);
  });
  it('a night that is still to come belongs to yesterday only if there was work or a registration then', async () => {
    await shift(mia, '2027-02-09', '17:00', '22:00');
    await shift(mia, '2027-02-10', '00:00', '06:00');
    expect(await open()).toEqual([['Mia Knapp', '2027-02-10', 'open', '00:00']]);
    await tell('done', [mia, '2027-02-09']);
    expect(await open()).toEqual([]);
    await tell('undo', [mia, '2027-02-09']);
    await worked(mia, '2027-02-09', '16:00', '21:00');
    expect(await open()).toEqual([['Mia Knapp', '2027-02-09', 'late', '17:00']]);
  });
  it('leave out whoever is ill or away on that day', async () => {
    await shift(mia, '2027-02-12');
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, half_day) values ($1,$2,'2027-02-12','2027-02-12','sick','approved',false)`, [b.orgId, mia]);
    expect(await open()).toEqual([]);
  });
});

describe('a registered day', () => {
  it('is off the list, and comes back when it is undone', async () => {
    await shift(mia, '2027-02-12');
    expect((await tell('done', [mia, '2027-02-12'])).status).toBe(200);
    expect((await tell('done', [mia, '2027-02-12'])).status).toBe(200); // a second tap changes nothing
    expect(await open()).toEqual([]);
    await tell('undo', [mia, '2027-02-12']);
    expect(await open()).toHaveLength(1);
    const { rows } = await b.db.query<{ action: string }>(`select action from zt_audit_log where org_id = $1 and action like 'casual.%' order by id`, [b.orgId]);
    expect(rows.map((r) => r.action)).toEqual(['casual.registered', 'casual.undone']);
  });
  it('is one for two shifts around midnight, before the work and after it', async () => {
    await shift(mia, '2027-02-08', '17:00', '22:00');
    await shift(mia, '2027-02-09', '00:00', '06:00');
    await shift(mia, '2027-02-12', '17:00', '22:00');
    await shift(mia, '2027-02-13', '00:00', '06:00');
    expect(await open()).toEqual([['Mia Knapp', '2027-02-12', 'open', '17:00']]);
    await worked(mia, '2027-02-08', '16:00', '21:00');
    await worked(mia, '2027-02-09', '23:00', '23:00');
    await b.db.query(`update zt_time_entries set start_at = '2027-02-08T23:00:00Z', end_at = '2027-02-09T05:00:00Z' where date = '2027-02-09'`);
    await tell('done', [mia, '2027-02-08'], [mia, '2027-02-12']);
    expect(await open()).toEqual([]);
    // somebody who registered both days has nothing to take back
    await tell('done', [mia, '2027-02-09'], [mia, '2027-02-13']);
    expect(await open()).toEqual([]);
  });
  it('has to be cancelled when the shift is gone or nobody came', async () => {
    await shift(mia, '2027-02-12');
    await shift(mia, '2027-02-08');
    await tell('done', [mia, '2027-02-12'], [mia, '2027-02-08']);
    await b.db.query(`update zt_shifts set deleted_at = now() where org_id = $1 and date = '2027-02-12'`, [b.orgId]);
    expect(await open()).toEqual([
      ['Mia Knapp', '2027-02-08', 'cancel', null],
      ['Mia Knapp', '2027-02-12', 'cancel', null],
    ]);
    await worked(mia, '2027-02-08');
    expect(await open()).toEqual([['Mia Knapp', '2027-02-12', 'cancel', null]]);
  });
});

describe('who sees and ticks them', () => {
  it('is whoever is in charge of the person, and payroll', async () => {
    await shift(mia, '2027-02-12');
    expect(await open(lead)).toHaveLength(1);
    expect(await open(office)).toHaveLength(1);
    await b.as(office);
    expect((await tell('done', [mia, '2027-02-12'])).status).toBe(200);
  });
  it('is nobody else, and only people hired by the day have such days', async () => {
    await b.as(tom);
    expect((await tell('done', [mia, '2027-02-12'])).status).toBe(401);
    await b.as(lead);
    expect((await tell('done', [tom, '2027-02-12'])).status).toBe(404);
    await b.as(boss);
    expect((await tell('done', [tom, '2027-02-12'])).status).toBe(400);
  });
});

it('payroll gets each day with its hours and whether it was registered', async () => {
  await worked(mia, '2027-01-15');
  await worked(mia, '2027-01-16', '10:00', '12:30');
  await worked(tom, '2027-01-15');
  await tell('done', [mia, '2027-01-15']);
  const files = await payrollFiles(b.db, await b.session(boss), 2027, 1);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(files.files[0].content as unknown as ArrayBuffer);
  const rows = wb.getWorksheet('Fallweise Beschäftigte')!.getSheetValues().slice(1).map((r) => (r as unknown[]).slice(2));
  expect(rows).toEqual([
    ['Name', 'Tag', 'Stunden', 'Angemeldet'],
    ['Mia Knapp', '15.1.2027', 6, '10.2.2027'],
    ['Mia Knapp', '16.1.2027', 2.5, 'nein'],
  ]);
});

it('payroll gets an evening that goes on after midnight as one day', async () => {
  const sheet = async (month: number) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await payrollFiles(b.db, await b.session(boss), 2027, month)).files[0].content as unknown as ArrayBuffer);
    return wb.getWorksheet('Fallweise Beschäftigte')!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(3));
  };
  await worked(mia, '2027-01-15', '14:00', '23:00');
  await worked(mia, '2027-01-16', '00:00', '01:00'); // from 1:00
  await worked(mia, '2027-01-16', '17:00', '20:00');
  await worked(mia, '2027-01-31', '14:00', '23:00');
  await worked(mia, '2027-02-01', '00:00', '01:00');
  await tell('done', [mia, '2027-01-15'], [mia, '2027-01-31']);
  expect(await sheet(1)).toEqual([['15.1.2027', 10, '10.2.2027'], ['16.1.2027', 3, 'nein'], ['31.1.2027', 9, '10.2.2027']]);
  // the hour counts for the next month, but it was registered with the evening
  expect(await sheet(2)).toEqual([['1.2.2027', 1, '10.2.2027']]);
});

describe('what goes on after midnight is counted for payroll as it is for the account', () => {
  const days = async (month: number) => {
    const s = await b.session(boss);
    return (await casualWork(b.db, s, await evaluateOrgMonth(b.db, s, 2027, month))).map((x) => [x.date, x.minutes, !!x.registered]);
  };
  const entry = (date: string, from: string, to: string, type = 'work') =>
    b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source) values ($1,$2,$3,$4,$5,0,$6,'office','timer')`, [b.orgId, mia, date, localDateTimeToInstant(date, from, 'Europe/Vienna'), localDateTimeToInstant(date, to, 'Europe/Vienna'), type]);
  const rules = (r: object) => b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify(r)]);
  afterEach(async () => {
    await b.db.query(`update zt_orgs set settings = settings - array['travelCountsAsWork','roundingMinutes','autoBreakDeduction','fixedBreakAgreement'] where id = $1`, [b.orgId]);
  });
  it('without a way home that does not count', async () => {
    await rules({ travelCountsAsWork: false });
    await entry('2027-01-15', '15:00', '23:30');
    await entry('2027-01-16', '00:00', '01:30', 'ride');
    await entry('2027-01-16', '17:00', '20:00');
    await entry('2027-01-31', '15:00', '23:30');
    await entry('2027-02-01', '00:00', '01:30', 'ride');
    await entry('2027-02-01', '17:00', '20:00');
    await tell('done', [mia, '2027-01-31']);
    expect(await days(1)).toEqual([['2027-01-15', 510, false], ['2027-01-16', 180, false], ['2027-01-31', 510, true]]);
    expect(await days(2)).toEqual([['2027-02-01', 180, false]]);
  });
  it('rounded', async () => {
    await rules({ roundingMinutes: 15 });
    await entry('2027-01-15', '15:00', '23:00');
    await entry('2027-01-16', '00:00', '00:52');
    await entry('2027-01-16', '17:00', '20:00');
    expect(await days(1)).toEqual([['2027-01-15', 525, false], ['2027-01-16', 180, false]]);
  });
  it('less the break that is taken off', async () => {
    await rules({ autoBreakDeduction: true, fixedBreakAgreement: true });
    await entry('2027-01-15', '17:00', '22:00');
    await entry('2027-01-16', '00:30', '07:30');
    await entry('2027-01-16', '20:00', '22:00');
    expect(await days(1)).toEqual([['2027-01-15', 690, false], ['2027-01-16', 120, false]]);
  });
  it('as one line for the first of a month', async () => {
    await entry('2027-01-31', '15:00', '23:30');
    await entry('2027-02-01', '00:00', '01:00');
    await entry('2027-02-01', '01:10', '02:00');
    await tell('done', [mia, '2027-01-31']);
    expect(await days(2)).toEqual([['2027-02-01', 110, true]]);
  });
});
