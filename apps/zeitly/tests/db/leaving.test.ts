import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());
const mails: string[] = [];
vi.mock('@/lib/mail', async (original) => ({ ...(await original<object>()), sendMail: async (m: { text: string }) => (mails.push(m.text), { ok: true }) }));

import * as absences from '@/app/api/absences/route';
import * as orgRoute from '@/app/api/admin/org/route';
import * as vacation from '@/app/api/admin/vacation/route';
import * as payroll from '@/app/api/export/payroll/route';
import * as send from '@/app/api/export/send/route';
import * as periods from '@/app/api/periods/route';
import * as api from '@/app/api/v1/[...path]/route';
import { createApiKey } from '@/lib/apikeys';
import { leavingNotes, leavingOf } from '@/lib/leaving';
import { vacationYears } from '@/lib/vacation';

let b: Bench;
let admin: string;
let manager: string;
let u: string;
const TODAY = '2026-12-15';
const leave = async (today = TODAY) => (await leavingOf(b.db, await b.org(), [await b.user(u)], today))[0];
/** In the app for years; for newer accounts nobody knows what was open before. */
const longStanding = (id: string) => b.db.query(`update zt_users set created_at = '2021-01-01' where id = $1`, [id]);
const setEnd = (endDate: string | null) => b.db.query(`update zt_users set employment = employment || jsonb_build_object('endDate', $2::text) where id = $1`, [u, endDate]);
const approve = async (month: number, body: object = {}) => {
  const r = await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: u, year: 2026, month, force: true, note: 'geprüft', ...body } });
  expect([r.status, r.body.error]).toEqual([200, undefined]);
};
const reopen = async (month: number, terms: 'keep' | 'today') => {
  const r = await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2026, month, reason: 'Austritt', terms } });
  expect([r.status, r.body.error]).toEqual([200, undefined]);
};
const sheet = async (month = 11) => {
  const r = await b.call(payroll.GET, { url: `/api/export/payroll?year=2026&month=${month}` });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await r.res.arrayBuffer());
  const ws = wb.getWorksheet('Austritte');
  return ws ? ws.getSheetValues().slice(1).map((row) => (row as unknown[]).slice(1)) : null;
};

beforeAll(async () => {
  b = await createBench();
  admin = await b.addUser('admin', 'Ada Admin', { recordsTime: false });
  manager = await b.addUser('manager', 'Mia Leitung', { recordsTime: false });
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.db.query(`delete from zt_users where id <> all($1::uuid[])`, [[admin, manager]]);
  await b.db.query(`update zt_orgs set settings = '{"normalWeeklyMinutes":2400}'`);
  u = await b.addUser('employee', 'Vera Vorbei', { startDate: '2020-01-01', trackingStart: '2026-11-01', endDate: '2026-11-30', openingBalanceMinutes: 600 }, manager);
  await longStanding(u);
  await b.as(admin);
});

describe('somebody who leaves', () => {
  it('has the rest of earlier years, the share of the last one and the time account', async () => {
    expect((await b.call(vacation.POST, { body: { userId: u, kind: 'start', date: '2026-01-01', days: 32 } })).status).toBe(201);
    expect((await b.call(absences.POST, { body: { userId: u, type: 'vacation', dateFrom: '2026-11-02', dateTo: '2026-11-04' } })).status).toBe(201);
    const l = await leave();
    // 7 left of 2025, 25 × 334/365, less 3 taken; 18 other working days in November without a booking
    expect(l.vacation).toMatchObject({ days: 26.88, after: 2.12, used: 3, over: 0 });
    expect(l.balanceMinutes).toBe(600 - 18 * 480);
    expect(l).toMatchObject({ approved: false, otherEnd: [] });
    // everybody who looks at the account before the last day sees the same rest
    expect((await vacationYears(b.db, await b.org(), [await b.user(u)], 2026, TODAY)).get(u)).toMatchObject({ available: 32, after: 2.12, left: 26.88 });
  });
  it('has no final balance before the last day', async () => {
    expect((await leave('2026-11-29')).balanceMinutes).toBeNull();
    expect((await leave('2026-11-30')).balanceMinutes).toBe(600 - 21 * 480);
  });
  it('is not charged for vacation after the last day, and open requests are named', async () => {
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-26','2026-12-04','vacation','approved'), ($1,$2,'2026-11-09','2026-11-10','vacation','requested')`, [b.orgId, u]);
    const l = await leave();
    expect([l.vacation.used, l.requested]).toEqual([3, 2]);
    expect(leavingNotes(l).join(' ')).toContain('2 Tage Urlaub sind beantragt');
    expect(leavingNotes(l).join(' ')).toContain('Resturlaub aus Vorjahren ist nicht eingetragen');
  });
  it('is told when the last month was approved with another last day, until it is approved again', async () => {
    await setEnd(null);
    await approve(11);
    await setEnd('2026-11-13');
    expect(await leave()).toMatchObject({ approved: true, otherEnd: [{ month: 11, open: false }] });
    expect(leavingNotes(await leave())[0]).toMatch(/^November 2026 rechnet noch mit einem anderen letzten Arbeitstag\. .*Zeitkonto nicht\.$/);
    const r = await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2026, month: 11, reason: 'Austritt', terms: 'today' } });
    expect([r.status, r.body.error]).toEqual([200, undefined]);
    await approve(11);
    expect(await leave()).toMatchObject({ approved: true, otherEnd: [], balanceMinutes: 600 - 10 * 480 });
  });
  it('gets a note for every closed month that goes by another last day, also after or before the last one', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"trackingStart":"2026-10-01","endDate":null}' where id = $1`, [u]);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-16','2026-11-20','vacation','approved')`, [b.orgId, u]);
    await approve(10);
    await approve(11);
    await setEnd('2026-10-30');
    expect(await leave()).toMatchObject({ otherEnd: [{ month: 10 }, { month: 11 }], vacation: { used: 5 } });
    expect(leavingNotes(await leave())[0]).toMatch(/^Oktober 2026 und November 2026 rechnen/);
    await reopen(10, 'today');
    await reopen(11, 'today');
    expect(await leave()).toMatchObject({ otherEnd: [], vacation: { used: 0 } });
    // and the other way round: approved with an early day that is moved back later
    await setEnd('2026-11-13');
    await approve(10);
    await approve(11);
    await setEnd('2026-12-11');
    expect((await leave()).otherEnd).toMatchObject([{ month: 11, open: false }]);
  });
  it('gets a note for a month that was opened again with its earlier contract', async () => {
    await setEnd(null);
    await approve(11);
    await setEnd('2026-11-13');
    await reopen(11, 'keep');
    const l = await leave();
    expect(l).toMatchObject({ approved: false, otherEnd: [{ month: 11, open: true }] });
    expect(leavingNotes(l)[0]).toContain('zuerst freigeben');
  });
  it('gets no note when the month was approved without a last day and that is the last of the month', async () => {
    await setEnd(null);
    await approve(11);
    await setEnd('2026-11-30');
    expect(await leave()).toMatchObject({ approved: true, otherEnd: [] });
  });
  it('gets no note for months approved before they were stored whole, on the first look already', async () => {
    await approve(11);
    await b.db.query(`update zt_periods set snapshot = null where user_id = $1`, [u]);
    expect((await leave()).otherEnd).toEqual([]);
  });
  it('is told when the contract changed in the last year, or the account was entered in the year of the hire', async () => {
    const earlier = [{ weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false, vacationDaysPerYear: 25, until: '2026-01-31' }];
    await b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [u, JSON.stringify({ earlier, workDays: [1, 2, 3], vacationDaysPerYear: 15 })]);
    expect(leavingNotes(await leave()).join(' ')).toContain('Der Vertrag wurde 2026 geändert');
    await b.db.query(`update zt_users set employment = employment || '{"earlier":[],"startDate":"2026-08-01"}' where id = $1`, [u]);
    expect(leavingNotes(await leave()).join(' ')).not.toMatch(/Der Vertrag wurde|liegt im Eintrittsjahr/);
    expect((await b.call(vacation.POST, { body: { userId: u, kind: 'start', date: '2026-08-01', days: 7 } })).status).toBe(201);
    expect(leavingNotes(await leave()).join(' ')).toContain('Der Stand vom 1.8.2026 liegt im Eintrittsjahr. Gerechnet ist, dass er 15 Tage Anspruch');
  });
  it('at the end of a season is not given the vacation of two years', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"startDate":"2026-12-05","trackingStart":"2026-12-05","endDate":"2027-04-04","vacationDaysPerYear":30,"workDays":[1,2,3,4,5,6]}', created_at = '2027-01-01' where id = $1`, [u]);
    const person = await b.user(u);
    const of = async (year: number) => (await vacationYears(b.db, await b.org(), [person], year, '2027-01-15')).get(u)!;
    // in the app from the first day on, though the account was made later: nothing can be open from before
    expect(await of(2026)).toMatchObject({ unknown: false, left: 9.95 });
    expect(await of(2027)).toMatchObject({ unknown: false, carryOver: 9.95, left: 9.95 });
    expect((await leavingOf(b.db, await b.org(), [person], '2027-04-10'))[0].vacation.days).toBe(9.95);
  });
  it('gets a hint that fits the contract when the account is above zero', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"openingBalanceMinutes":20000}' where id = $1`, [u]);
    expect(leavingNotes(await leave()).join(' ')).toContain('§ 19e AZG');
    await b.db.query(`update zt_users set employment = employment || '{"allIn":true}' where id = $1`, [u]);
    expect(leavingNotes(await leave()).join(' ')).toContain('All-in-Vertrag');
  });
  it('is nobody whose last day belongs to an earlier job', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"startDate":"2027-03-01"}' where id = $1`, [u]);
    expect(await leavingOf(b.db, await b.org(), [await b.user(u)], TODAY)).toEqual([]);
  });
  it('gets corrections of earlier months into the final balance', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"trackingStart":"2026-10-01"}' where id = $1`, [u]);
    await approve(10);
    await approve(11);
    const before = (await leave()).balanceMinutes!;
    expect((await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2026, month: 10, reason: 'Nachtrag' } })).status).toBe(200);
    await b.entry(u, '2026-10-05', '08:00', '16:30', 30);
    await approve(10);
    expect((await leave()).balanceMinutes).toBe(before + 480);
  });
});

describe('the payroll run of the last month', () => {
  it('has a sheet whose numbers add up, only in that month and only for people one may see', async () => {
    await b.call(vacation.POST, { body: { userId: u, kind: 'start', date: '2026-06-01', days: 20 } });
    await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-07-01', days: -2.5, note: 'Auszahlung' } });
    const [head, row, ...more] = (await sheet())!;
    expect(more).toEqual([]);
    const v = Object.fromEntries(head.map((h, i) => [h, row[i]]));
    expect(v).toMatchObject({ Name: 'Vera Vorbei', 'Letzter Arbeitstag': '30.11.2026', 'Urlaub offen T': 15.38, 'Übertrag oder Stand T': 20, 'Anteil nach dem Austritt T': -2.12, 'Korrekturen T': -2.5, 'Zeitkonto h': 10 - 21 * 8 });
    expect(await sheet(10)).toBeNull();
    const other = await b.addUser('manager', 'Olaf Andere', { recordsTime: false });
    await b.as(other);
    expect(await sheet()).toBeNull();
    await b.as(manager);
    expect((await sheet())!.length).toBe(2);
  });
  it('tells the same in the mail and in the API', async () => {
    const r = await b.call(send.POST, { body: { year: 2026, month: 11, includeJournals: false, markExported: false } });
    expect(r.status).toBe(200);
    expect(mails.at(-1)).toContain('- Vera Vorbei');
    expect(mails.at(-1)).toMatch(/Austritte .*:\n- Vera Vorbei \(P-\d+\), letzter Arbeitstag 30\.11\.2026: offener Urlaub 22,88 Tage, Zeitkonto -158:00 h \[vorläufig\]\n/);
    const { key } = await createApiKey(b.db, b.orgId, 'LV', ['read:payroll'], { id: admin, email: null });
    const leaving = async (month: number) => (await b.call(api.GET, { url: `/api/v1/payroll/2026/${month}`, params: { path: ['payroll', '2026', String(month)] }, headers: { authorization: `Bearer ${key}` } })).body.leaving;
    expect(await leaving(11)).toMatchObject([{ userId: u, endDate: '2026-11-30', vacationDays: 22.88, vacationDaysOver: 0, balance: 10 - 21 * 8, approved: false, notes: [expect.stringContaining('Vorläufig'), expect.any(String)] }]);
    expect([await leaving(10), await leaving(12)]).toEqual([[], []]);
    await b.call(vacation.POST, { body: { userId: u, kind: 'correction', date: '2026-07-01', days: -30, note: 'Auszahlung' } });
    expect(await leaving(11)).toMatchObject([{ vacationDays: 0, vacationDaysOver: 7.12 }]);
    // an account of this year without a balance has no figure anywhere
    await b.db.query(`update zt_users set created_at = '2026-05-01' where id = $1`, [u]);
    expect(await leaving(11)).toMatchObject([{ vacationDays: null, vacationDaysOver: null, notes: expect.arrayContaining([expect.stringContaining('Urlaubsstand ist nicht eingetragen')]) }]);
    expect((await sheet())![1][3]).toBe('nicht bekannt');
    await b.call(send.POST, { body: { year: 2026, month: 11, includeJournals: false, markExported: false } });
    expect(mails.at(-1)).toContain('offener Urlaub nicht bekannt, Stand fehlt');
  });
  it('goes by the last day that is entered now, also for an approved month', async () => {
    await setEnd(null);
    await approve(11);
    expect(await sheet()).toBeNull();
    await setEnd('2026-11-30');
    expect((await sheet())![1][1]).toBe('Vera Vorbei');
  });
  it('has people who record no time, with their vacation only', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"recordsTime":false}' where id = $1`, [u]);
    const lohn = await b.addUser('payroll', 'Paula Lohn', { startDate: '2020-01-01', endDate: '2026-11-30' });
    await longStanding(lohn);
    const found = await leavingOf(b.db, await b.org(), [await b.user(u), await b.user(lohn)], TODAY);
    expect(found.map((l) => [l.name, l.vacation.days, l.balanceMinutes, leavingNotes(l).join(' ').includes('Vorläufig')])).toEqual([['Paula Lohn', 22.88, null, false], ['Vera Vorbei', 22.88, null, false]]);
    expect((await sheet())!.slice(1).map((r) => [r[1], r[3], r[4]])).toEqual([['Paula Lohn', 22.88, ''], ['Vera Vorbei', 22.88, '']]);
  });
});

describe('the year somebody is hired in', () => {
  it('follows the setting of the company', async () => {
    const hired = new Date().toISOString().slice(0, 4);
    u = await b.addUser('employee', 'Nina Neu', { startDate: `${Number(hired) + 1}-10-15` }, manager);
    const days = async () => (await vacationYears(b.db, await b.org(), [await b.user(u)], Number(hired) + 2, TODAY)).get(u)!;
    expect(await days()).toMatchObject({ carryOver: 25, entitlement: 25 });
    expect((await b.call(orgRoute.PATCH, { method: 'PATCH', body: { rules: { firstYearVacation: 'months' } } })).status).toBe(200);
    expect(await days()).toMatchObject({ carryOver: 7, entitlement: 25 });
    expect((await b.call(orgRoute.PATCH, { method: 'PATCH', body: { rules: { firstYearVacation: 'half' } } })).status).toBe(400);
  });
});
