import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as account from '@/app/api/admin/vacation/route';
import * as exportMe from '@/app/api/me/export/route';
import { apiSession } from '@/lib/auth';
import { runRetention } from '@/lib/maintenance';
import { absenceCalendar } from '@/lib/team-absences';
import { vacationTable, vacationYears } from '@/lib/vacation';

let b: Bench;
let admin: string;
let manager: string;
let u: string;
const add = (body: object) => b.call(account.POST, { body: { userId: u, ...body } });
const year = async (y: number, today = '2026-12-31') => (await vacationYears(b.db, await b.org(), [await b.user(u)], y, today)).get(u)!;
const off = async (dateFrom: string, dateTo: string) => {
  const r = await b.call(absences.POST, { body: { userId: u, type: 'vacation', dateFrom, dateTo } });
  expect([r.status, r.body.error]).toEqual([201, undefined]);
};

beforeAll(async () => {
  b = await createBench();
  admin = await b.addUser('admin', 'Ada Admin', {});
  manager = await b.addUser('manager', 'Mia Leitung', { startDate: '2020-01-01' });
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  u = await b.addUser('employee', 'Uwe Urlaub', { startDate: '2020-01-01' }, manager);
  await b.as(admin);
});

describe('carry-over', () => {
  it('needs a start: without one each year stands alone', async () => {
    await off('2027-02-01', '2027-02-05');
    expect(await year(2027)).toMatchObject({ carryOver: null, start: null, entitlement: 25, available: 25, left: 20 });
    expect(await year(2028)).toMatchObject({ carryOver: null, available: 25, left: 25 });
  });
  it('from the start on, what is left goes over to the next year', async () => {
    await off('2027-02-01', '2027-02-05'); // before the start: part of its number
    expect((await add({ kind: 'start', date: '2027-03-01', days: 30 })).status).toBe(201);
    await off('2027-07-05', '2027-07-16');
    expect(await year(2027)).toMatchObject({ start: { date: '2027-03-01', days: 30 }, carryOver: null, available: 30, ahead: 10, left: 20 });
    expect(await year(2028)).toMatchObject({ carryOver: 20, entitlement: 25, available: 45, left: 45, old: 0 });
    expect(await year(2029)).toMatchObject({ carryOver: 45, available: 70, old: 20 });
    // nothing changes for the years before
    expect(await year(2026)).toMatchObject({ carryOver: null, available: 25 });
  });
  it('people who were hired after the company began start with nothing before', async () => {
    const hired = new Date().toISOString().slice(0, 7);
    u = await b.addUser('employee', 'Nina Neu', { startDate: `${hired}-01` }, manager);
    const y = Number(hired.slice(0, 4));
    expect(await year(y)).toMatchObject({ carryOver: 0, available: 25 });
    expect(await year(y + 1)).toMatchObject({ carryOver: 25, available: 50 });
  });
  it('the oldest days are used first', async () => {
    await add({ kind: 'start', date: '2026-01-01', days: 35 });
    expect((await year(2027)).old).toBe(10);
    await off('2027-02-01', '2027-02-05');
    expect((await year(2027)).old).toBe(5);
    await off('2027-03-01', '2027-03-12');
    expect((await year(2027)).old).toBe(0);
  });
  it('a start of more than two years of vacation says that some of it is older', async () => {
    await add({ kind: 'start', date: '2027-01-01', days: 58 });
    await off('2027-02-01', '2027-02-05');
    expect((await year(2027)).old).toBe(3);
  });
  it('days granted last year are not old', async () => {
    await add({ kind: 'start', date: '2026-01-01', days: 25 });
    await add({ kind: 'correction', date: '2026-07-01', days: 5, note: 'mehr Arbeitstage' });
    expect(await year(2027)).toMatchObject({ carryOver: 30, old: 0 });
  });
  it('somebody who comes back starts again, whatever was entered before', async () => {
    await b.db.query(`insert into zt_vacation_bookings (org_id, user_id, kind, date, days) values ($1,$2,'start','2024-01-01',40)`, [b.orgId, u]);
    await b.db.query(`update zt_users set employment = employment || '{"startDate":"2027-11-02"}' where id = $1`, [u]);
    expect(await year(2027)).toMatchObject({ carryOver: 0, available: 25 });
    expect(await year(2028)).toMatchObject({ carryOver: 25, available: 50 });
  });
  it('the list shows every year once and stops with the last day of work', async () => {
    const list = async () => (await vacationTable(b.db, await b.org(), await b.user(u), '2027-06-01')).map((v) => [v.year, v.available]);
    expect(await list()).toEqual([[2028, 25], [2027, 25]]);
    await add({ kind: 'start', date: '2025-05-01', days: 10 });
    await add({ kind: 'start', date: '2027-01-01', days: 30 });
    expect(await list()).toEqual([[2028, 55], [2027, 30], [2026, 35], [2025, 10]]);
    await b.db.query(`update zt_users set employment = employment || '{"endDate":"2026-06-30"}' where id = $1`, [u]);
    expect(await list()).toEqual([[2026, 35], [2025, 10]]);
  });
  it('corrections count in their year and move on with the rest', async () => {
    await add({ kind: 'start', date: '2027-01-01', days: 25 });
    expect((await add({ kind: 'correction', date: '2027-05-10', days: -2.5, note: 'Auszahlung' })).status).toBe(201);
    expect(await year(2027)).toMatchObject({ corrections: -2.5, available: 22.5 });
    expect(await year(2028)).toMatchObject({ carryOver: 22.5, corrections: 0 });
  });
  it('the contract on 1 January decides, and nobody gets days after leaving', async () => {
    u = await b.addUser('employee', 'Vera Vertrag', { startDate: '2020-01-01', endDate: '2028-06-30', vacationDaysPerYear: 15, earlier: [{ weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false, vacationDaysPerYear: 25, until: '2027-05-31' }] }, manager);
    expect([(await year(2027)).entitlement, (await year(2028)).entitlement, (await year(2029)).entitlement]).toEqual([25, 15, 0]);
  });
  it('several people at once give the same as each alone', async () => {
    const other = await b.addUser('employee', 'Olga Ohne', { startDate: '2020-01-01' }, manager);
    await add({ kind: 'start', date: '2026-01-01', days: 12 });
    await off('2027-02-01', '2027-02-05');
    const [x, y] = [await b.user(u), await b.user(other)];
    const both = await vacationYears(b.db, await b.org(), [x, y], 2027, '2027-06-01');
    for (const p of [x, y]) expect(both.get(p.id)).toEqual((await vacationYears(b.db, await b.org(), [p], 2027, '2027-06-01')).get(p.id));
  });
});

describe('entries of the account', () => {
  it('only admins make them, and only sensible ones', async () => {
    expect((await add({ kind: 'start', date: '2027-01-15', days: 5 })).status).toBe(400);
    expect((await add({ kind: 'correction', date: '2027-01-15', days: 5 })).status).toBe(400);
    expect((await add({ kind: 'correction', date: '2027-01-15', days: 0, note: 'x' })).status).toBe(400);
    expect((await add({ kind: 'start', date: '2027-01-01', days: 5 })).status).toBe(201);
    expect((await add({ kind: 'start', date: '2027-01-01', days: 6 })).status).toBe(409);
    expect((await add({ kind: 'correction', date: '2026-12-15', days: 2, note: 'zu früh' })).body.error).toContain('enthält schon alles davor');
    expect((await add({ kind: 'start', date: '2019-12-01', days: 5 })).body.error).toContain('Eintritt ist am 1.1.2020');
    for (const who of [manager, u]) {
      await b.as(who);
      expect((await add({ kind: 'correction', date: '2027-01-15', days: 5, note: 'selbst' })).status).toBeGreaterThanOrEqual(401);
    }
    expect((await year(2027)).available).toBe(5);
  });
  it('never reach another company', async () => {
    const org = (await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('andere', 'Andere GmbH') returning id`)).rows[0].id;
    const stranger = (await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name) values ($1, 'x@andere.at', 'Xaver Anders') returning id`, [org])).rows[0].id;
    const booking = (await b.db.query<{ id: string }>(`insert into zt_vacation_bookings (org_id, user_id, kind, date, days) values ($1,$2,'start','2027-01-01',9) returning id`, [org, stranger])).rows[0].id;
    expect((await add({ userId: stranger, kind: 'start', date: '2027-02-01', days: 1 })).status).toBe(404);
    expect((await b.call(account.DELETE, { method: 'DELETE', url: `/api/admin/vacation?id=${booking}` })).status).toBe(404);
    expect((await b.db.query(`select 1 from zt_vacation_bookings where org_id = $1 and deleted_at is null`, [org])).rows).toHaveLength(1);
  });
  it('can be taken out again and leave a trace', async () => {
    const r = await add({ kind: 'start', date: '2027-01-01', days: 5 });
    const del = await b.call(account.DELETE, { method: 'DELETE', url: `/api/admin/vacation?id=${r.body.booking.id}` });
    expect(del.status).toBe(200);
    expect((await year(2027)).available).toBe(25);
    const { rows } = await b.db.query<{ action: string }>(`select action from zt_audit_log where entity = 'vacation' and entity_id = $1 order by id`, [r.body.booking.id]);
    expect(rows.map((x) => x.action)).toEqual(['vacation.create', 'vacation.delete']);
  });
  it('are part of the personal data export', async () => {
    await add({ kind: 'correction', date: '2027-01-15', days: 2, note: 'Bonus' });
    await b.as(u);
    const r = await b.call(exportMe.GET, { method: 'GET', url: '/api/me/export?format=json' });
    expect(r.body.vacation_account).toMatchObject([{ kind: 'correction', days: 2, note: 'Bonus' }]);
  });
});

describe('the retention run', () => {
  it('keeps what is left when old years are deleted', async () => {
    const cut = new Date().getUTCFullYear() - 8;
    u = await b.addUser('employee', 'Alt Gedient', { startDate: `${cut - 5}-01-01`, trackingStart: `${cut}-01-01` }, manager);
    await b.db.query(`insert into zt_vacation_bookings (org_id, user_id, kind, date, days) values ($1,$2,'start',$3,40)`, [(await b.org()).id, u, `${cut}-01-01`]);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'vacation','approved')`, [(await b.org()).id, u, `${cut}-07-01`, `${cut}-07-14`]);
    const [now, before] = [cut + 8, await year(cut + 8)];
    const actor = { id: admin, email: 'a@b.at', ip: null };
    await runRetention(b.db, (await b.org()).id, actor);
    expect(await year(now)).toEqual(before);
    await runRetention(b.db, (await b.org()).id, actor);
    expect(await year(now)).toEqual(before);
    const kept = (await b.db.query<{ id: string }>(`select id from zt_vacation_bookings where user_id = $1`, [u])).rows;
    expect(kept).toHaveLength(1);
    await b.as(admin);
    expect((await b.call(account.DELETE, { method: 'DELETE', url: `/api/admin/vacation?id=${kept[0].id}` })).status).toBe(409);
  });
  it('gets along with a start that no longer counts because the person was hired again', async () => {
    const first = new Date().getUTCFullYear() - 7;
    u = await b.addUser('employee', 'Wieder Da', { startDate: `${first}-06-01` }, manager);
    for (const d of [`${first - 1}-01-01`, `${first}-01-01`]) await b.db.query(`insert into zt_vacation_bookings (org_id, user_id, kind, date, days) values ($1,$2,'start',$3,20)`, [b.orgId, u, d]);
    await runRetention(b.db, b.orgId, { id: admin, email: 'a@b.at', ip: null });
    expect(await year(first)).toMatchObject({ carryOver: null, available: 25 }); // hired before the account existed here
  });
});

describe('the team calendar', () => {
  it('shows a manager the team, with requests marked, and nobody else', async () => {
    const stranger = await b.addUser('employee', 'Fred Fremd', { startDate: '2020-01-01' });
    await off('2027-09-06', '2027-09-07');
    await b.call(absences.POST, { body: { userId: stranger, type: 'sick', dateFrom: '2027-09-06', dateTo: '2027-09-07' } });
    await b.as(u);
    await b.call(absences.POST, { body: { type: 'time_comp', dateFrom: '2027-09-10', dateTo: '2027-09-10', halfDay: true } });
    await b.as(manager);
    const c = await absenceCalendar(b.db, (await apiSession())!, 2027, 9);
    expect(c.rows.map((r) => r.user.id)).toContain(u);
    expect(c.rows.map((r) => r.user.id)).not.toContain(stranger);
    expect(c.absences.every((a) => a.user_id !== stranger)).toBe(true);
    const cells = c.rows.find((r) => r.user.id === u)!.cells;
    expect(cells[5]).toEqual({ date: '2027-09-06', free: false, absence: { type: 'vacation', half: false, requested: false } });
    expect(cells[9].absence).toEqual({ type: 'time_comp', half: true, requested: true });
    expect(cells[4].free).toBe(true); // Sunday
    const noClock = await b.addUser('employee', 'Otto Ohneuhr', { startDate: '2020-01-01', recordsTime: false }, manager);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-09-20','2027-09-20','vacation','approved')`, [b.orgId, noClock]);
    const again = await absenceCalendar(b.db, (await apiSession())!, 2027, 9);
    expect(again.rows.map((r) => r.user.id)).toContain(noClock);
    expect(c.days[5].away).toBe(1);
  });
});
