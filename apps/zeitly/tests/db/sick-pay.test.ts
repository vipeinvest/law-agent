import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { GET } from '@/app/api/export/payroll/route';
import { addDays, addYears, toISODate } from '@/domain/time';
import { reducedSickPay, sickPayAhead } from '@/lib/sick-pay';
import { upcoming } from '@/lib/upcoming';

let b: Bench;
const today = toISODate(new Date(), 'Europe/Vienna');
beforeAll(async () => {
  b = await createBench();
});
afterAll(() => b.close());
const sick = (userId: string, from: string, to: string, type = 'sick') => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, created_by) values ($1,$2,$3,$4,$5,'approved',$2)`, [b.orgId, userId, from, to, type]);

describe('continued pay', () => {
  it('payroll sees which days of a month are no longer paid in full', async () => {
    const ida = await b.addUser('employee', 'Ida Lang', { startDate: '2025-09-01' });
    await b.db.query(`update zt_users set personnel_no = '17' where id = $1`, [ida]);
    // six weeks in the first year: 30 work days, Epiphany is none of them
    await sick(ida, '2025-12-29', '2026-03-31');
    await sick(await b.addUser('employee', 'Udo Urlaub', { startDate: '2025-09-01' }), '2026-01-01', '2026-03-31', 'vacation');
    await sick(await b.addUser('employee', 'Otto Ohne', {}), '2026-01-01', '2026-03-31'); // first day not known
    await sick(await b.addUser('owner', 'Carla Chefin', { startDate: '2025-09-01' }), '2026-01-01', '2026-03-31');
    const org = await b.org();
    expect(await reducedSickPay(b.db, org, 2026, 1)).toEqual([]);
    expect((await reducedSickPay(b.db, org, 2026, 2)).map((x) => [x.name, x.pn, x.pay, x.from, x.to, x.days])).toEqual([['Ida Lang', '17', 'half', '2026-02-11', '2026-02-27', 13]]);
    expect((await reducedSickPay(b.db, org, 2026, 3)).map((x) => [x.pay, x.from, x.to, x.days])).toEqual([['half', '2026-03-02', '2026-03-10', 7], ['none', '2026-03-11', '2026-03-31', 15]]);
    await b.as(await b.addUser('admin', 'Berta Boss', { startDate: '2020-01-01' }));
    const wb = new ExcelJS.Workbook();
    const res = await GET(new Request('http://x/api/export/payroll?year=2026&month=3&format=xlsx') as never, {} as never);
    await wb.xlsx.load(await res.arrayBuffer());
    const rows = wb.getWorksheet('Entgeltfortzahlung')!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(1));
    expect(rows.slice(0, 2)).toEqual([['17', 'Ida Lang', 'halb', '2.3.2026', '10.3.2026', 7], ['17', 'Ida Lang', 'keines', '11.3.2026', '31.3.2026', 15]]);
  });

  it('separate sick leaves are separate lines, and half a day is half a day', async () => {
    const paul = await b.addUser('employee', 'Paul Pause', { startDate: '2025-09-01' });
    await sick(paul, '2025-11-03', '2025-12-31');
    await sick(paul, '2026-02-02', '2026-02-04');
    await sick(paul, '2026-02-19', '2026-02-20');
    await sick(paul, '2026-02-23', '2026-02-24'); // only a weekend in between
    await b.db.query(`update zt_absences set half_day = true where user_id = $1 and date_from = '2026-02-23'`, [paul]);
    expect((await reducedSickPay(b.db, await b.org(), 2026, 2, [paul])).map((x) => [x.pay, x.from, x.to, x.days])).toEqual([['half', '2026-02-02', '2026-02-04', 3], ['half', '2026-02-19', '2026-02-24', 3]]);
  });

  it('a sick leave reported in parts ends full pay on the same day as in one', async () => {
    const start = addDays(addYears(today, -5), -200);
    const [one, two] = [await b.addUser('employee', 'Eins Teil', { startDate: start }), await b.addUser('employee', 'Zwei Teile', { startDate: start })];
    await sick(one, addDays(today, -75), addDays(today, 5));
    await sick(two, addDays(today, -75), addDays(today, -4));
    await sick(two, addDays(today, -3), addDays(today, 5));
    const ahead = (await sickPayAhead(b.db, await b.org(), today)).filter((x) => [one, two].includes(x.userId));
    expect(ahead).toHaveLength(2);
    expect(ahead[0].half! < today).toBe(true);
    expect([ahead[1].half, ahead[1].none]).toEqual([ahead[0].half, ahead[0].none]);
  });

  it('says in time when full pay ends, only for people who are ill now', async () => {
    await b.db.query(`delete from zt_absences`);
    const start = addDays(addYears(today, -5), -200);
    const now = await b.addUser('employee', 'Nora Noch', { startDate: start });
    await sick(now, addDays(today, -45), addDays(today, 3));
    const back = await b.addUser('employee', 'Bea Zurück', { startDate: start });
    await sick(back, addDays(today, -60), addDays(today, -1));
    const org = await b.org();
    const ahead = await sickPayAhead(b.db, org, today);
    expect(ahead.map((x) => x.name)).toEqual(['Nora Noch']);
    // eight weeks, and as many days more as there were public holidays
    expect(ahead[0].half! >= addDays(today, 11) && ahead[0].half! <= addDays(today, 18)).toBe(true);
    expect(await upcoming(b.db, org, today)).toContainEqual({ id: now, name: 'Nora Noch', date: ahead[0].half, kind: 'half_pay' });
    await b.db.query(`update zt_users set active = false where id = $1`, [now]);
    expect((await upcoming(b.db, org, today)).filter((x) => x.id === now)).toEqual([]);
    await b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [now, JSON.stringify({ endDate: addDays(today, 5) })]);
    expect((await sickPayAhead(b.db, await b.org(), today))[0]).toMatchObject({ half: null, none: null });
  });
});

it('a free contract has no continued pay', async () => {
  const kim = await b.addUser('employee', 'Kim Kurs', { startDate: '2025-09-01', freelance: true });
  await sick(kim, '2025-12-29', '2026-03-31');
  expect((await reducedSickPay(b.db, await b.org(), 2026, 3)).filter((x) => x.userId === kim)).toEqual([]);
  await sick(kim, addDays(today, -3), addDays(today, 3));
  expect((await sickPayAhead(b.db, await b.org(), today)).filter((x) => x.userId === kim)).toEqual([]);
});
