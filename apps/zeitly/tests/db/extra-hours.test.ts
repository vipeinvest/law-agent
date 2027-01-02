import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { payrollFiles } from '@/lib/export/payroll-files';
import { PATCH } from '@/app/api/admin/org/route';
import { evaluateOrgMonth } from '@/lib/export/common';
import { wageRows } from '@/lib/export/wages';
import { extraWeeksOf } from '@/lib/period';
import { extraHours } from '@/lib/extra-hours';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let boss: string, nina: string, tina: string;
/** 20 h, Monday to Friday, 4 h a day. */
const HALF = { weeklyMinutes: 1200, startDate: '2026-09-01' };
beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Bernd Boss', { recordsTime: false });
  nina = await b.addUser('manager', 'Nina Lead', { recordsTime: false });
  tina = await b.addUser('employee', 'Tina Teilzeit', HALF, nina);
  const [fred, gina, voll] = [await b.addUser('employee', 'Fred Frei', HALF), await b.addUser('employee', 'Gina Gleit', { ...HALF, gleitzeit: true }), await b.addUser('employee', 'Volker Voll')];
  for (const u of [tina, fred, gina, voll]) {
    for (let d = 1; d <= 30; d++) {
      const date = `2026-09-${String(d).padStart(2, '0')}`;
      if ([0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay())) continue;
      // two hours more on the 8th and the 9th; Fred makes up for it on the 23rd
      const hours = u === voll ? 8 : d === 8 || d === 9 ? 6 : u === fred && d === 23 ? 0 : 4;
      if (hours) await b.entry(u, date, '08:00', `${String(8 + hours).padStart(2, '0')}:00`);
    }
  }
});
afterAll(async () => {
  await b.close();
});

it('names part-time people with extra hours in the quarter, and what is not made up for', async () => {
  const list = async (who: string) => (await extraHours(b.db, await b.session(who), 2026, 3)).map((p) => [p.name, p.extra, p.open, p.planned]);
  expect(await list(boss)).toEqual([
    ['Tina Teilzeit', 240, 240, 0],
    ['Fred Frei', 240, 0, 0],
  ]);
  expect(await list(nina)).toEqual([['Tina Teilzeit', 240, 240, 0]]);
  expect(await extraHours(b.db, await b.session(boss), 2199, 1)).toEqual([]);
});

it('stands in the workbook of the last month of the quarter', async () => {
  const sheet = async (month: number) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await payrollFiles(b.db, await b.session(boss), 2026, month)).files[0].content as never);
    const ws = wb.getWorksheet('Mehrarbeit 3. Quartal');
    return ws && ws.getRows(1, ws.rowCount)!.map((r) => (r.values as unknown[]).slice(1));
  };
  expect(await sheet(8)).toBeUndefined();
  expect((await sheet(9))!.slice(1)).toEqual([expect.arrayContaining(['Tina Teilzeit', 4, 4, 0]), expect.arrayContaining(['Fred Frei', 4, 0, 0])]);
});

describe('at the edges', () => {
  // 1 July 2026 is a Wednesday, 30 September as well
  const july = { weeklyMinutes: 1200, startDate: '2026-06-08', trackingStart: '2026-06-08' };
  /** Works the 4 hours of the contract from June to September, and other hours on some days. */
  const person = async (name: string, employment: Record<string, unknown>, other: Record<string, number>, until = '2026-09-30', usual = 4) => {
    const id = await b.addUser('employee', name, employment);
    for (let d = new Date('2026-06-08T12:00:00Z'); d.toISOString().slice(0, 10) <= until; d = new Date(d.getTime() + 86400000)) {
      const date = d.toISOString().slice(0, 10);
      if ([0, 6].includes(d.getUTCDay())) continue;
      const hours = other[date] ?? usual;
      if (hours) await b.entry(id, date, '08:00', `${String(8 + hours).padStart(2, '0')}:00`);
    }
    return id;
  };
  const of = async (id: string, quarter = 3) => {
    const p = (await extraHours(b.db, await b.session(boss), 2026, quarter, { userIds: [id] }))[0];
    return p && [p.extra, p.open];
  };

  it('a week belongs to the quarter it ends in, with all its days', async () => {
    const id = await person('Vera Viertel', july, { '2026-06-29': 6, '2026-09-28': 6, '2026-09-29': 6 });
    expect(await of(id, 2)).toBeUndefined();
    expect(await of(id, 3)).toEqual([120, 120]);
  });

  it('counts hours before the time account starts', async () => {
    const id = await person('Silke Start', { ...july, trackingStart: '2026-08-01' }, { '2026-07-07': 6 });
    expect(await of(id)).toEqual([120, 120]);
  });

  it('days nobody recorded before the time account starts make up for nothing', async () => {
    const late = { weeklyMinutes: 1200, startDate: '2021-03-01', trackingStart: '2026-07-20' };
    const id = await b.addUser('employee', 'Lena Spaet', late);
    for (let d = new Date('2026-07-20T12:00:00Z'); d.toISOString().slice(0, 10) <= '2026-09-30'; d = new Date(d.getTime() + 86400000)) {
      const date = d.toISOString().slice(0, 10);
      if (![0, 6].includes(d.getUTCDay())) await b.entry(id, date, '08:00', date === '2026-08-11' ? '14:00' : '12:00');
    }
    expect(await of(id)).toEqual([120, 120]);
  });

  it('only looks at the weeks of the part-time contract without flexitime', async () => {
    const terms = { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false, targetMode: 'contract' };
    const full = await person('Uwe Umstieg', { startDate: '2026-06-08', trackingStart: '2026-06-08', earlier: [{ until: '2026-08-02', ...terms }] }, { '2026-07-07': 6, '2026-08-11': 6 });
    expect((await of(full))?.[0]).toBe(120);
    expect((await of(full))?.[1]).toBe(120);
    const flex = await person('Gert Gleitzeit', { ...july, gleitzeit: true, earlier: [{ until: '2026-08-30', ...terms }] }, { '2026-07-07': 6 });
    expect(await of(flex)).toEqual([120, 120]);
  });

  it('hours that an all-in salary covered are not taken for paid ones', async () => {
    const terms = { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: true, targetMode: 'contract' };
    // an hour more each day in the weeks from 3 August, and in one week of September that is kept as time
    const more: Record<string, number> = {};
    for (const [first, days] of [['2026-08-03', 26], ['2026-09-07', 5]] as const) for (let i = 0; i < days; i++) more[new Date(Date.parse(`${first}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10)] = 5;
    const id = await person('Alma Wechsel', { ...july, earlier: [{ until: '2026-08-16', ...terms }] }, more);
    const org = (await b.db.query<{ settings: object }>(`select settings from zt_orgs where id = $1`, [b.orgId])).rows[0].settings;
    try {
      await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ overtimeAccount: { from: '2026-01', overtime: 'pay', extra: 'pay', surcharge: 'time', percent50: 50, percent100: 100 } })]);
      const august = await extraWeeksOf(b.db, await b.org(), await b.user(id), 2026, 8);
      expect(august.paid).toBe(600); // two of the four weeks
    } finally {
      await b.db.query(`update zt_orgs set settings = $2::jsonb where id = $1`, [b.orgId, JSON.stringify(org)]);
    }
  });

  it('a closed month keeps the contract it was approved with, and leavers are settled with their last month', async () => {
    const id = await person('Klara Klar', july, { '2026-07-07': 6 });
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, approved_at) values ($1,$2,2026,7,'approved',now())`, [b.orgId, id]);
    await evaluateUserMonth(b.db, await b.org(), await b.user(id), 2026, 7); // stores what was approved
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes": 2400}' where id = $1`, [id]);
    expect((await of(id))?.[0]).toBe(120);
    const gone = await person('Ausgetreten', { ...july, endDate: '2026-07-31' }, { '2026-07-07': 6 }, '2026-07-31');
    expect(await of(gone)).toBeUndefined();
  });
});

it('hours up to 40 have a wage type of their own where the collective agreement has 38,5, and are no part-time work', async () => {
  const org = await createBench();
  const lena = await org.addUser('admin', 'Lena Leitung', { recordsTime: false });
  const [paul, vera] = [await org.addUser('employee', 'Paul Teilzeit', HALF), await org.addUser('employee', 'Vera Vollzeit', { weeklyMinutes: 2310, startDate: '2026-09-01' })];
  for (const d of ['07', '08', '09', '10', '11']) {
    await org.entry(vera, `2026-09-${d}`, '08:00', '16:00');
    await org.entry(paul, `2026-09-${d}`, '08:00', '13:00');
  }
  await org.as(lena);
  const save = async (rules: object) => expect((await org.call(PATCH, { method: 'PATCH', body: { rules } })).status).toBe(200);
  const rows = async () => {
    const [company, data] = [await org.org(), await evaluateOrgMonth(org.db, await org.session(lena), 2026, 9)];
    return Object.fromEntries([paul, vera].map((id) => [id === paul ? 'paul' : 'vera', Object.fromEntries(wageRows(company, { ...data, employees: data.employees.filter((e) => e.user.id === id) }).filter((r) => ['1050', '1060', '1100'].includes(r.code)).map((r) => [r.code, r.qty]))]));
  };
  const quarter = async () => (await extraHours(org.db, await org.session(lena), 2026, 3)).map((p) => [p.name, p.extra]);
  await save({ normalWeeklyMinutes: 2310, fullTimeWeeklyMinutes: 2310, overtimeThresholdWeeklyMinutes: 2310 });
  expect(await rows()).toEqual({ paul: { 1050: 5 }, vera: { 1100: 1.5 } });
  await save({ fullTimeWeeklyMinutes: 2400, overtimeThresholdWeeklyMinutes: 2400 });
  // until the company says what they bring they stay with the other extra hours
  expect(await rows()).toEqual({ paul: { 1050: 5 }, vera: { 1050: 1.5 } });
  // and a file that leaves those out goes on without them
  const file = { columns: [{ key: 'pn' }, { key: 'code' }, { key: 'qty' }], separator: ';', decimal: ',', header: true, charset: 'utf-8', without: ['mehrarbeit'], client: '7' };
  await org.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [org.orgId, JSON.stringify({ payrollFile: file })]);
  await save({ differenceSurcharge: 'low' });
  const stored = async () => (await org.org()).settings.payrollFile;
  expect(await stored()).toEqual({ ...file, without: ['mehrarbeit', 'difference'] });
  await org.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [org.orgId, JSON.stringify({ payrollFile: file })]);
  await save({ differenceSurcharge: 'low' });
  expect(await stored()).toEqual(file); // chosen by the office since
  expect(await rows()).toEqual({ paul: { 1050: 3.5, 1060: 1.5 }, vera: { 1060: 1.5 } });
  expect(await quarter()).toEqual([['Paul Teilzeit', 210]]);
  await save({ differenceSurcharge: 'high' });
  expect(await rows()).toEqual({ paul: { 1050: 5 }, vera: { 1060: 1.5 } });
  expect(await quarter()).toEqual([['Paul Teilzeit', 300]]);
  await org.close();
});
