import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import ExcelJS from 'exceljs';
import * as payroll from '@/app/api/export/payroll/route';
import * as periods from '@/app/api/periods/route';
import { evaluateUserMonth } from '@/lib/period';
import { teleworkDays, teleworkWithoutAgreement } from '@/lib/telework';

let b: Bench;
const TODAY = '2026-12-15';
const list = async (today = TODAY) => (await teleworkWithoutAgreement(b.db, (await b.org()).id, today)).map((x) => [x.name, x.days]);
/** Works on these days of November, from home unless said otherwise. */
const works = async (user: string, days: number[], change = `location = 'remote'`) => {
  for (const d of days) await b.db.query(`update zt_time_entries set ${change} where id = $1`, [await b.entry(user, `2026-11-${String(d).padStart(2, '0')}`, '08:00', '12:00', 0)]);
};

beforeAll(async () => {
  b = await createBench();
});
afterAll(async () => b.close());

describe('telework without an agreement', () => {
  it('names who works from home regularly, not who does it now and then', async () => {
    const [often, seldom, signed, office] = [await b.addUser('employee', 'Olga Oft'), await b.addUser('employee', 'Selma Selten'), await b.addUser('employee', 'Vera Vertrag', { teleworkAgreement: true }), await b.addUser('employee', 'Bodo Büro')];
    await works(often, [2, 3, 4, 5, 6]);
    await works(seldom, [2, 3, 4, 5]);
    await works(signed, [2, 3, 4, 5, 6]);
    await works(office, [2, 3, 4, 5, 6], `location = 'office'`);
    // twice on the same day is one day; deleted records and being on call do not count
    await b.db.query(`update zt_time_entries set location = 'remote' where id = $1`, [await b.entry(seldom, '2026-11-05', '13:00', '17:00', 0)]);
    await works(seldom, [9], `location = 'remote', deleted_at = now()`);
    await works(seldom, [10], `location = 'remote', type = 'oncall'`);
    expect(await list()).toEqual([['Olga Oft', 5]]);
    // the agreement is there
    await b.db.query(`update zt_users set employment = employment || '{"teleworkAgreement": true}' where id = $1`, [often]);
    expect(await list()).toEqual([]);
  });
  it('looks at the last 90 days and only at people who are still there', async () => {
    const late = await b.addUser('employee', 'Lea Lang');
    await works(late, [16, 17, 18, 19, 20]);
    expect(await list('2026-11-19')).toEqual([]);
    expect(await list('2026-11-20')).toEqual([['Lea Lang', 5]]);
    expect(await list('2027-02-13')).toEqual([['Lea Lang', 5]]);
    expect(await list('2027-02-14')).toEqual([]);
    await b.db.query(`update zt_users set employment = employment || '{"endDate": "2026-12-14"}' where id = $1`, [late]);
    expect(await list('2026-12-14')).toEqual([['Lea Lang', 5]]);
    expect(await list()).toEqual([]);
  });
});

describe('telework days of the year', () => {
  const sheet = async (month: number) => {
    const { res } = await b.call(payroll.GET, { method: 'GET', url: `/api/export/payroll?year=2026&month=${month}` });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const rows: string[][] = [];
    wb.getWorksheet('Telearbeit 2026')?.eachRow((x) => rows.push((x.values as unknown[]).slice(1).map((c) => String(c ?? ''))));
    return rows;
  };
  it('counts what the months count, stays with an approved month and names the open ones', async () => {
    const boss = await b.addUser('owner', 'Ina Inhaber');
    const p = await b.addUser('employee', 'Jana Jahr', { startDate: '2026-01-01', trackingStart: '2026-01-01' });
    const day = async (date: string, from: string, to: string, rest = 0, change = `location = 'remote'`) => b.db.query(`update zt_time_entries set ${change} where id = $1`, [await b.entry(p, date, from, to, rest)]);
    for (const d of ['02', '03', '04']) await day(`2026-03-${d}`, '08:00', '12:00');
    await day('2026-03-04', '13:00', '15:00', 0, `location = 'office'`); // partly in the office
    await day('2026-03-05', '08:00', '08:30', 30); // nothing left after the break
    await day('2026-03-06', '08:00', '12:00', 0, `location = 'remote', type = 'oncall'`);
    await day('2026-05-04', '08:00', '12:00');
    await day('2026-05-05', '08:00', '12:00', 0, `location = 'remote', deleted_at = now()`);
    await b.db.query(`update zt_time_entries set start_at = null, end_at = null, duration_minutes = 240 where id = $1`, [await b.entry(p, '2026-05-06', '08:00', '12:00')]);
    await b.db.query(`update zt_time_entries set location = 'remote' where user_id = $1 and date = '2026-05-06'`, [p]);
    const [org, user] = [await b.org(), await b.user(p)];
    const months = await Promise.all([1, 2, 3, 4, 5].map(async (m) => (await evaluateUserMonth(b.db, org, user, 2026, m)).summary.remoteOnlyDays));
    expect(months).toEqual([0, 0, 2, 0, 2]);
    expect((await teleworkDays(b.db, org, [p], 2026, 5)).get(p)).toEqual({ months, total: 4, open: [3, 5] });

    await b.as(boss);
    expect((await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: p, year: 2026, month: 3 } })).status).toBe(200);
    // an approved month stays as approved, whatever happens to its records
    await b.db.query(`update zt_time_entries set location = 'office' where user_id = $1 and date = '2026-03-02'`, [p]);
    const [head, ...rows] = await sheet(5);
    expect(head.slice(1)).toEqual(['Name', 'Jänner', 'Februar', 'März', 'April', 'Mai', 'Summe bis Mai', 'Hinweis']);
    expect(rows.map((r) => r.slice(1))).toEqual([['Jana Jahr', '0', '0', '2', '0', '2', '4', 'noch nicht freigegeben: Mai']]);
    expect((await sheet(3)).slice(1).map((r) => r[5])).toEqual(['2']);
    expect(await sheet(2)).toEqual([]);
  });

  it('goes by the rules of the month: rounding, and those kept when it was opened again', async () => {
    await b.as(await b.addUser('owner', 'Olga Oben'));
    const p = await b.addUser('employee', 'Rita Rundung', { startDate: '2026-01-01', trackingStart: '2026-01-01' });
    const day = async (date: string, from: string, to: string, change = `location = 'remote'`) => b.db.query(`update zt_time_entries set ${change} where id = $1`, [await b.entry(p, date, from, to, 0)]);
    const rules = (r: object) => b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify(r)]);
    await rules({ roundingMinutes: 15, travelCountsAsWork: false });
    await day('2026-02-03', '08:00', '12:00');
    await day('2026-02-04', '19:00', '19:05'); // nothing after rounding
    await day('2026-02-05', '08:00', '12:00');
    await day('2026-02-05', '13:00', '14:00', `location = 'office', type = 'travel'`);
    const both = async () => {
      const [org, user] = [await b.org(), await b.user(p)];
      return [(await evaluateUserMonth(b.db, org, user, 2026, 2)).summary.remoteOnlyDays, (await teleworkDays(b.db, org, [p], 2026, 2)).get(p)?.total];
    };
    expect(await both()).toEqual([2, 2]);
    for (const action of ['approve', 'reopen']) expect((await b.call(periods.POST, { body: { action, gapsSeen: true, userId: p, year: 2026, month: 2, reason: 'Nachtrag' } })).status).toBe(200);
    await rules({ roundingMinutes: 0, travelCountsAsWork: true });
    expect(await both()).toEqual([2, 2]);
  });
});
