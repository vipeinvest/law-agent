/** Building sites: hours that the weather took, entered once for the crew, paid and reported on their own. */
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as route from '@/app/api/admin/bad-weather/route';
import * as file from '@/app/api/export/bad-weather/route';
import { badWeatherYear } from '@/domain/bad-weather';
import { getSession } from '@/lib/auth';
import { badWeatherDay, badWeatherList } from '@/lib/bad-weather';
import { evaluateOrgMonth } from '@/lib/export/common';
import { wageRows } from '@/lib/export/wages';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let admin: string, polier: string, anton: string, bence: string, zoe: string, site: string;
const DAY = '2026-11-12';
beforeAll(async () => {
  b = await createBench();
  admin = await b.addUser('admin', 'Adam Büro');
  polier = await b.addUser('manager', 'Petra Polier');
  [anton, bence] = [await b.addUser('employee', 'Anton Maurer', {}, polier), await b.addUser('employee', 'Bence Maurer', {}, polier)];
  zoe = await b.addUser('employee', 'Zoe Andere');
  site = (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name) values ($1, 'B-7', 'Wohnbau Nord') returning id`, [b.orgId])).rows[0].id;
});
afterAll(() => b.close());
beforeEach(async () => {
  for (const t of ['zt_time_entries', 'zt_periods', 'zt_audit_log', 'zt_absences', 'zt_timers']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.db.query(`update zt_orgs set settings = settings || '{"badWeather": true}'::jsonb where id = $1`, [b.orgId]);
  await b.as(polier);
});
const work = (who: string, start: string, end: string, date = DAY) => b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source, status) values ($1,$2,$3::date,($3::text || ' ' || $4)::timestamp at time zone 'Europe/Vienna',($3::text || ' ' || $5)::timestamp at time zone 'Europe/Vienna',0,'work','field','manual','submitted')`, [b.orgId, who, date, start, end]);
const send = (more: object = {}) => b.call(route.POST, { body: { date: DAY, userIds: [anton, bence], minutes: null, reason: 'rain', projectId: site, ...more } });
const stored = async () => (await b.db.query<{ name: string; type: string; minutes: number; note: string; status: string }>(`select u.name, a.type, a.minutes, a.note, a.status from zt_absences a join zt_users u on u.id = a.user_id where a.org_id = $1 and a.deleted_at is null order by u.name`, [b.orgId])).rows;

describe('hours the weather took', () => {
  it('everybody gets what is missing of the own day', async () => {
    await work(anton, '07:00', '11:30');
    const day = await badWeatherDay(b.db, (await getSession())!, DAY);
    expect(day.map((p) => [p.name, p.worked, p.open, p.state])).toEqual([['Anton Maurer', 270, 210, null], ['Bence Maurer', 0, 480, null], ['Petra Polier', 0, 480, null]]);
    expect(await send()).toMatchObject({ status: 201, body: { people: 2, minutes: 690 } });
    expect(await stored()).toEqual([{ name: 'Anton Maurer', type: 'bad_weather', minutes: 210, note: 'Regen', status: 'approved' }, { name: 'Bence Maurer', type: 'bad_weather', minutes: 480, note: 'Regen', status: 'approved' }]);
    // nobody gets a day twice
    expect((await send()).body.error).toBe('Anton Maurer: Der Tag ist schon voll.');
    const { summary } = await evaluateUserMonth(b.db, await b.org(), await b.user(anton), 2026, 11);
    const d = summary.days.find((x) => x.date === DAY)!;
    expect([d.targetMinutes, d.workedMinutes, d.creditMinutes, summary.badWeatherMinutes]).toEqual([480, 270, 210, 210]);
  });
  it('a free contract gets nothing for the weather', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"freelance": true}'::jsonb where id = $1`, [bence]);
    const day = await badWeatherDay(b.db, (await getSession())!, DAY);
    const sent = await send();
    await b.db.query(`update zt_users set employment = employment - 'freelance' where id = $1`, [bence]);
    expect(day.find((p) => p.id === bence)?.state).toBe('Freier Vertrag: kein Schlechtwetter');
    expect([sent.status, await stored()]).toEqual([409, []]);
  });
  it('so many hours for all, but never more than the day has left', async () => {
    await work(anton, '07:00', '14:00');
    expect((await send({ minutes: 120 })).body).toEqual({ people: 2, minutes: 180 });
    expect((await stored()).map((r) => r.minutes)).toEqual([60, 120]);
    // a second shower on the same day
    expect((await badWeatherDay(b.db, (await getSession())!, DAY)).map((p) => [p.lost, p.open])).toEqual([[60, 0], [120, 360], [0, 480]]);
    expect((await send({ userIds: [bence], minutes: 60, reason: 'wind', projectId: null })).status).toBe(201);
    expect((await evaluateUserMonth(b.db, await b.org(), await b.user(bence), 2026, 11)).summary.badWeatherMinutes).toBe(180);
  });
  it('all of them or nobody: free days, leave, a running clock and closed months', async () => {
    const no = async (more: object = {}) => {
      const r = await send(more);
      expect(await stored()).toHaveLength(0);
      return [r.status, r.body.error];
    };
    expect(await no({ date: '2026-11-14' })).toEqual([409, 'Anton Maurer: An diesem Tag ist frei.']);
    expect(await no({ userIds: [anton, zoe] })).toEqual([404, 'Mitarbeiter nicht gefunden.']);
    expect((await no({ date: '2099-01-05' }))[0]).toBe(400);
    expect((await no({ projectId: crypto.randomUUID() }))[0]).toBe(400);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,11,'approved')`, [b.orgId, bence]);
    expect((await no())[0]).toBe(409);
    await b.as(anton);
    expect((await send()).status).toBe(401);
    // nobody asks for bad weather: whoever leads the site decides
    expect((await b.call(absences.POST, { body: { dateFrom: DAY, dateTo: DAY, type: 'bad_weather' } })).status).toBe(400);
    await b.as(polier);
    await b.db.query(`update zt_orgs set settings = settings - 'badWeather' where id = $1`, [b.orgId]);
    expect((await no())[0]).toBe(403);
  });
  it('goes to payroll in hours and into the list for the BUAK', async () => {
    await work(anton, '07:00', '11:30');
    await send();
    await send({ date: '2026-12-01', userIds: [anton], reason: 'snow' });
    await b.as(admin);
    const s = (await getSession())!;
    const rows = wageRows(await b.org(), await evaluateOrgMonth(b.db, s, 2026, 11)).filter((r) => r.key === 'bad_weather');
    expect(rows.map((r) => [r.name, r.qty, r.unit, r.label])).toEqual([['Anton Maurer', 3.5, 'Stunden', 'Schlechtwetter (60 %)'], ['Bence Maurer', 8, 'Stunden', 'Schlechtwetter (60 %)']]);
    const list = await badWeatherList(b.db, s, 2026, 12);
    expect(list.map((p) => [p.name, p.minutes, p.year, p.days.map((d) => [d.date, d.minutes, d.reason, d.project])])).toEqual([['Anton Maurer', 480, 690, [['2026-12-01', 480, 'Schnee', 'B-7 – Wohnbau Nord']]]]);
    const r = await file.GET(new Request('http://x/?m=2026-11') as never, { params: {} } as never);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await r.arrayBuffer()) as never);
    const cells = (n: string) => (wb.getWorksheet(n)!.getSheetValues() as unknown[][]).slice(1).map((x) => x.slice(1));
    expect(cells('Schlechtwetter')[1]).toEqual([expect.anything(), 'Anton Maurer', '12.11.2026', 3.5, 'Regen', 'B-7 – Wohnbau Nord']);
    expect(cells('Summen').slice(1).map((x) => x.slice(1))).toEqual([['Anton Maurer', 3.5, 3.5, 316.5], ['Bence Maurer', 8, 8, 312]]);
    await b.as(polier);
    expect((await file.GET(new Request('http://x/?m=2026-11') as never, { params: {} } as never)).status).toBe(401);
  });
  it('whoever turns out to be ill that day has no bad weather', async () => {
    await send();
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-11','2026-11-13','sick','approved')`, [b.orgId, bence]);
    expect((await evaluateUserMonth(b.db, await b.org(), await b.user(bence), 2026, 11)).summary.badWeatherMinutes).toBeUndefined();
    await b.as(admin);
    expect((await badWeatherList(b.db, (await getSession())!, 2026, 11)).map((p) => p.name)).toEqual(['Anton Maurer']);
  });
  it('hours entered afterwards are not paid twice without anybody noticing', async () => {
    await send();
    await work(anton, '07:00', '11:30');
    await b.as(admin);
    const list = await badWeatherList(b.db, (await getSession())!, 2026, 11);
    expect(list.map((p) => [p.name, p.days.map((d) => d.over)])).toEqual([['Anton Maurer', [270]], ['Bence Maurer', [0]]]);
  });
  it('the year of the BUAK begins in November', () => {
    expect([badWeatherYear('2026-11-01'), badWeatherYear('2027-10-31')]).toEqual([{ from: '2026-11-01', to: '2027-10-31' }, { from: '2026-11-01', to: '2027-10-31' }]);
  });
});
