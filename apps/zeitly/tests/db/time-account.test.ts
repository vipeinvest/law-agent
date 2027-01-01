import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as api from '@/app/api/admin/time-account/route';
import * as orgApi from '@/app/api/admin/org/route';
import * as ownData from '@/app/api/me/export/route';
import * as payroll from '@/app/api/export/payroll/route';
import * as periods from '@/app/api/periods/route';
import { eachDay, isoWeekday } from '@/domain/time';
import { DEFAULT_OVERTIME } from '@/domain/settlement';
import { payrollFiles } from '@/lib/export/payroll-files';
import { extraHours } from '@/lib/extra-hours';
import { leavingIn } from '@/lib/leaving';
import { runRetention } from '@/lib/maintenance';
import { listUsers } from '@/lib/repo';
import { payrollCorrections } from '@/lib/payroll-report';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let boss: string;
let nina: string;
let other: string;
let lena: string;
let max: string;
beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Bernd Boss', { recordsTime: false });
  nina = await b.addUser('manager', 'Nina Lead');
  other = await b.addUser('manager', 'Otto Other', { recordsTime: false });
  lena = await b.addUser('payroll', 'Lena Lohn');
  max = await b.addUser('employee', 'Max Muster', {}, nina);
});
afterAll(async () => {
  await b.close();
});

const rule = (over: object | null = {}) => b.db.query(`update zt_orgs set settings = settings || jsonb_build_object('overtimeAccount', $1::jsonb)`, [JSON.stringify(over && { ...DEFAULT_OVERTIME, from: '2026-09', ...over })]);
beforeEach(async () => {
  for (const t of ['zt_account_bookings', 'zt_overtime_decisions', 'zt_payroll_reports', 'zt_periods', 'zt_time_entries', 'zt_absences', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await rule();
  await b.as(boss);
});

/** Every working day of a month from 8 o'clock; half an hour of break. */
async function work(user: string, month: number, end: string, days = 31) {
  const last = new Date(Date.UTC(2026, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  for (const d of [...eachDay(`2026-${mm}-01`, `2026-${mm}-${last}`)].filter((x) => isoWeekday(x) <= 5).slice(0, days)) await b.entry(user, d, '08:00', end, 30);
}
/** Nothing changes the account after September. */
const away = async (user: string) => b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation','2026-10-01','2027-06-30','approved')`, [(await b.org()).id, user]);
const of = async (user: string, month: number) => (await evaluateUserMonth(b.db, await b.org(), await b.user(user), 2026, month)).summary;
const post = (body: object) => b.call(api.POST, { body });
const decide = (mode: string, more: object = {}, userId = max, month = 9) => post({ action: 'decide', userId, year: 2026, month, mode, ...more });
const book = (kind: string, minutes: number, reason = '', month = 9, more: object = {}) => post({ action: 'book', userId: max, year: 2026, month, kind, minutes, reason, ...more });
const period = (action: string, month: number, more: object = {}, userId = max) => b.call(periods.POST, { body: { action, gapsSeen: true, userId, year: 2026, month, ...more } });
const csv = async (month: number) =>
  (await (await b.call(payroll.GET, { method: 'GET', url: `/x?year=2026&month=${month}&format=csv` })).res.text())
    .replace('\uFEFF', '')
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.split(';'))
    .filter((c) => c[1] === 'Max Muster' && !['1000', '9000'].includes(c[3]))
    .map((c) => `${c[3]} ${c[5]}`);

describe('overtime at the end of the month', () => {
  it('off: reported and kept, as before', async () => {
    await rule(null);
    await work(max, 9, '17:30');
    expect(await of(max, 9)).toMatchObject({ overtimeMinutes: 22 * 60, balanceEndMinutes: 22 * 60 });
    expect(await csv(9)).toContain('1100 22');
    expect((await decide('time')).status).toBe(409);
    expect((await book('payout', 60)).status).toBe(409);
  });

  it('paid hours leave the account; the next months go on from there', async () => {
    await work(max, 9, '17:30');
    await work(max, 10, '16:30', 0);
    expect((await of(max, 9)).balanceEndMinutes).toBe(0);
    expect(await csv(9)).toContain('1100 22');
    expect((await of(max, 10)).balanceStartMinutes).toBe(0);
    expect((await period('approve', 9)).status).toBe(200);
    expect((await of(max, 10)).balanceStartMinutes).toBe(0);
  });

  it('a decision for one month: part paid, the rest is time with its surcharge', async () => {
    await work(max, 9, '17:30');
    await b.as(nina);
    expect((await decide('split', { pay50: 12 * 60 })).status).toBe(200);
    // 10 h stay, 5 h surcharge
    expect(await of(max, 9)).toMatchObject({ balanceEndMinutes: 15 * 60, settlement: { decided: 'split', paid50: 720, kept50: 600, bonus: 300 } });
    await b.as(boss);
    expect(await csv(9)).toContain('1100 12');
    expect((await decide('split', { pay50: 23 * 60 })).status).toBe(400);
    expect((await decide('rule')).status).toBe(200);
    expect((await of(max, 9)).settlement).toMatchObject({ decided: null, paid50: 22 * 60 });
  });

  it('kept with the surcharge paid: only the surcharge goes to payroll', async () => {
    await rule({ overtime: 'time', surcharge: 'pay' });
    await work(max, 9, '17:30');
    expect((await of(max, 9)).balanceEndMinutes).toBe(22 * 60);
    const lines = await csv(9);
    expect(lines).toContain('1150 22');
    expect(lines.some((l) => l.startsWith('1100'))).toBe(false);
  });

  it('all-in: no hours for payroll, whether the rule is on or not', async () => {
    const ann = await b.addUser('employee', 'Ann Allin', { allIn: true }, nina);
    await work(ann, 9, '17:30');
    const lines = async () => (await (await b.call(payroll.GET, { method: 'GET', url: '/x?year=2026&month=9&format=csv' })).res.text()).split('\n').filter((l) => /Ann Allin;2026-09;1[12]/.test(l));
    expect(await lines()).toEqual([]);
    expect(await of(ann, 9)).toMatchObject({ balanceEndMinutes: 0, overtimeMinutes: 22 * 60, settlement: { covered: 22 * 60 } });
    await rule(null);
    expect(await lines()).toEqual([]);
    await b.db.query(`update zt_users set active = false, deleted_at = now() where id = $1`, [ann]);
  });

  it('an approved month keeps its figures, a corrected one tells payroll the difference', async () => {
    await work(max, 9, '17:30');
    expect((await period('approve', 9)).status).toBe(200);
    expect((await decide('time')).status).toBe(409);
    expect((await book('correction', 60, 'x')).status).toBe(409);
    await rule({ overtime: 'time' });
    expect((await of(max, 9)).settlement).toMatchObject({ paid50: 22 * 60 });
    const f = await payrollFiles(b.db, await b.session(boss), 2026, 9);
    expect((await b.call(periods.POST, { body: { action: 'export', year: 2026, month: 9, periods: f.approvals, items: f.items } })).status).toBe(200);
    expect((await period('reopen', 9, { reason: 'Zeit statt Geld' })).status).toBe(200);
    // goes on with the rules of the approval
    expect((await of(max, 9)).settlement).toMatchObject({ rule: 'pay', paid50: 22 * 60 });
    expect((await decide('split', { pay50: 600 })).status).toBe(200);
    expect((await period('approve', 9)).status).toBe(200);
    const [m] = (await payrollCorrections(b.db, await b.session(boss))).months;
    expect(m.rows).toMatchObject([{ code: '1100', before: 22, after: 10, difference: -12 }]);
    expect((await of(max, 10)).balanceStartMinutes).toBe(18 * 60);
  });

  it('months approved before the rule stay as they are', async () => {
    await rule(null);
    await work(max, 9, '17:30');
    await period('approve', 9);
    await rule({ from: '2026-09' });
    expect((await of(max, 9)).settlement).toBeUndefined();
    await period('reopen', 9, { reason: 'nur ansehen' });
    expect((await of(max, 9)).balanceEndMinutes).toBe(22 * 60);
    expect((await of(max, 10)).balanceStartMinutes).toBe(22 * 60);
  });

  it('extra hours that are paid are no longer open in the quarter', async () => {
    const tina = await b.addUser('employee', 'Tina Teil', { weeklyMinutes: 1200 }, nina);
    for (const d of [...eachDay('2026-07-01', '2026-09-30')].filter((x) => isoWeekday(x) <= 5)) await b.entry(tina, d, '08:00', d.startsWith('2026-09-0') ? '13:00' : '12:00', 0);
    const open = async () => (await extraHours(b.db, await b.session(boss), 2026, 3)).find((p) => p.name === 'Tina Teil');
    const before = await open();
    expect(before!.open).toBeGreaterThan(0);
    expect((await decide('pay', {}, tina)).status).toBe(200);
    expect((await open())?.open ?? 0).toBe(0);
    expect((await of(tina, 9)).settlement!.paidExtra).toBe(before!.extra);
    // paid out by hand with the surcharge counts too, kept overtime that had its surcharge does not
    await decide('rule', {}, tina);
    await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation','2026-10-01','2027-06-30','approved')`, [(await b.org()).id, tina]);
    const pay = (kind: string) => post({ action: 'book', userId: tina, year: 2026, month: 9, kind, minutes: 60, reason: 'x' });
    expect([(await pay('payout')).status, (await open())!.open]).toEqual([200, before!.open]);
    expect([(await pay('payout50')).status, (await open())!.open]).toEqual([200, before!.open - 60]);
    await b.db.query(`update zt_users set active = false, deleted_at = now() where id = $1`, [tina]);
  });
});

describe('changes by hand', () => {
  it('corrections work without the rule too and are seen by the person', async () => {
    await rule(null);
    await work(max, 9, '17:30');
    expect((await book('correction', -22 * 60, '')).status).toBe(400);
    expect((await book('correction', -22 * 60, 'schon ausbezahlt')).status).toBe(200);
    expect(await of(max, 9)).toMatchObject({ balanceEndMinutes: 0, bookings: [{ kind: 'correction', minutes: -1320, reason: 'schon ausbezahlt' }] });
    expect((await of(max, 10)).balanceStartMinutes).toBe(0);
    await b.as(max);
    const own = await (await b.call(ownData.GET, { method: 'GET', url: '/x?format=xlsx' })).res.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(own);
    expect(wb.getWorksheet('Zeitkonto')!.getRow(2).values).toEqual([undefined, 2026, 9, 'Korrektur', -1320, 'schon ausbezahlt']);
  });

  it('pays credit out with or without a surcharge, but not more than there is', async () => {
    await rule({ overtime: 'time' });
    await work(max, 9, '17:30'); // 22 h and 11 h surcharge
    await away(max);
    expect((await book('payout', 34 * 60)).status).toBe(409);
    expect((await book('payout', -60)).status).toBe(400);
    expect((await book('payout', 20 * 60)).status).toBe(200);
    expect((await book('payout50', 14 * 60)).status).toBe(409);
    expect((await book('payout50', 13 * 60)).status).toBe(200);
    expect((await of(max, 9)).balanceEndMinutes).toBe(0);
    const lines = await csv(9);
    expect(lines).toEqual(expect.arrayContaining(['1110 20', '1100 13']));
  });

  it('what later months have used up cannot be paid out, nor what was paid out be paid as overtime', async () => {
    await rule({ overtime: 'time' });
    await work(max, 9, '17:30');
    // October was not worked: the credit is gone
    expect((await book('payout', 60)).status).toBe(409);
    await away(max);
    expect((await book('payout', 33 * 60)).status).toBe(200);
    expect((await decide('pay')).status).toBe(409);
    expect((await of(max, 9)).settlement).toMatchObject({ decided: null, kept50: 22 * 60 });
    expect((await book('payout', 60, '', 10, {})).status).toBe(409);
  });

  it('an approved running month does not hide what was paid out in one opened again', async () => {
    await rule({ overtime: 'time' });
    const early = await b.addUser('employee', 'Otto Offen', { trackingStart: '2026-09-01' }, nina);
    await work(early, 9, '17:30'); // 33 h with the surcharge
    await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation','2026-10-01','2026-10-31','approved')`, [(await b.org()).id, early]);
    await work(early, 11, '16:30', 20); // a day is missing
    vi.useFakeTimers({ now: new Date('2026-11-30T20:00:00Z'), toFake: ['Date'] });
    try {
      for (const x of [9, 10, 11]) expect((await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: early, year: 2026, month: x } })).status).toBe(200);
      expect((await b.call(periods.POST, { body: { action: 'reopen', userId: early, year: 2026, month: 9, reason: 'x' } })).status).toBe(200);
      const pay = (minutes: number) => post({ action: 'book', userId: early, year: 2026, month: 9, kind: 'payout', minutes, reason: 'x' });
      expect((await of(early, 11)).balanceEndMinutes).toBe(25 * 60);
      expect((await pay(26 * 60)).status).toBe(409);
      expect((await pay(25 * 60)).status).toBe(200);
      expect((await pay(60)).status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
  });

  it('credit is paid out in the running month too, and in no month after somebody left', async () => {
    const now = new Date();
    const [y, m] = [now.getUTCFullYear(), now.getUTCMonth() + 1];
    const id = await b.addUser('employee', 'Rita Rest', { trackingStart: now.toISOString().slice(0, 8) + '01', openingBalanceMinutes: 90 * 24 * 60 }, nina);
    await rule({ from: `${y}-01` });
    const at = (kind: string, year: number, month: number) => post({ action: 'book', userId: id, year, month, kind, minutes: 60, reason: 'x' });
    expect((await at('payout', y, m)).status).toBe(200);
    expect((await at('payout', y + 1, m)).status).toBe(409);
    const gone = await b.addUser('employee', 'Gina Geht', { startDate: '2026-01-01', trackingStart: '2026-09-01', endDate: '2026-09-30', openingBalanceMinutes: 6000 }, nina);
    for (const [month, status] of [[10, 409], [9, 200]]) expect((await post({ action: 'book', userId: gone, year: 2026, month, kind: 'correction', minutes: 60, reason: 'x' })).status).toBe(status);
    for (const u of [id, gone]) await b.db.query(`update zt_users set active = false, deleted_at = now() where id = $1`, [u]);
  });

  it('a decision or booking after the person confirmed the month is shown and not approved in passing', async () => {
    await work(max, 9, '17:30');
    await b.as(max);
    expect((await period('submit', 9)).status).toBe(200);
    await b.as(boss);
    const live = async () => evaluateUserMonth(b.db, await b.org(), await b.user(max), 2026, 9);
    expect((await live()).recalculatedAfterSubmission).toBe(false);
    await decide('time');
    expect(await live()).toMatchObject({ recalculatedAfterSubmission: true, changedAfterSubmission: false });
    await decide('rule');
    expect((await live()).recalculatedAfterSubmission).toBe(false);
    await book('correction', 60, 'x');
    expect((await live()).recalculatedAfterSubmission).toBe(true);
  });

  it('the same form sent twice is one booking, and it can be taken back', async () => {
    const request = randomUUID();
    expect((await book('correction', 90, 'x', 9, { request })).status).toBe(200);
    expect((await book('correction', 90, 'x', 9, { request })).status).toBe(200);
    const [x] = (await of(max, 9)).bookings!;
    expect((await of(max, 9)).bookings).toHaveLength(1);
    await b.as(nina);
    expect((await b.call(api.DELETE, { method: 'DELETE', body: { id: x.id } })).status).toBe(401);
    await b.as(boss);
    expect((await b.call(api.DELETE, { method: 'DELETE', body: { id: x.id } })).status).toBe(200);
    expect((await of(max, 9)).bookings).toBeUndefined();
    expect((await b.call(api.DELETE, { method: 'DELETE', body: { id: x.id } })).status).toBe(404);
  });

  it('is refused in an open month that lies before a closed one', async () => {
    await period('approve', 10);
    expect((await book('correction', 60, 'x', 9)).status).toBe(409);
    expect((await book('correction', 60, 'x', 11)).status).toBe(200);
  });
});

describe('who may', () => {
  it('managers decide for their own team, not for others or themselves; the account is for admins', async () => {
    await work(max, 9, '17:30');
    await work(nina, 9, '17:30');
    for (const [who, status] of [[max, 401], [lena, 401], [other, 404], [nina, 200]] as const) {
      await b.as(who);
      expect((await decide('time')).status, who).toBe(status);
    }
    await b.as(nina);
    expect((await decide('time', {}, nina)).status).toBe(403);
    expect((await book('correction', 60, 'x')).status).toBe(401);
    await b.as(boss);
    expect((await decide('time', {}, nina)).status).toBe(200);
  });

  it('settings: admins only, checked', async () => {
    const save = (overtimeAccount: unknown) => b.call(orgApi.PATCH, { method: 'PATCH', body: { overtimeAccount } });
    expect((await save({ ...DEFAULT_OVERTIME, from: '2026-13' })).status).toBe(400);
    expect((await save({ ...DEFAULT_OVERTIME, from: '2026-10', percent50: 25 })).status).toBe(200);
    // the first steps ask until somebody has said what should happen, as a new company starts with a rule nobody chose
    expect((await b.org()).settings).toMatchObject({ overtimeAccount: { from: '2026-10', percent50: 25 }, overtimeChosen: true });
    expect((await save(null)).status).toBe(200);
    expect((await b.org()).settings).toMatchObject({ overtimeAccount: null });
    await b.as(nina);
    expect((await save(null)).status).toBe(401);
  });
});

describe('work on public holidays', () => {
  const save = (holidayPayFrom: unknown) => b.call(orgApi.PATCH, { method: 'PATCH', body: { holidayPayFrom } });
  afterEach(() => b.db.query(`update zt_orgs set settings = settings - 'holidayPayFrom'`));

  it('is paid from the month in the settings on, with a wage type of its own', async () => {
    await b.entry(max, '2026-10-26', '08:00', '16:30', 30); // the national holiday, a Monday
    const before = (await of(max, 10)).balanceEndMinutes;
    expect(await csv(10)).toEqual(['1420 8', '2700 1']);
    expect((await save('2026-13')).status).toBe(400);
    expect((await save('2026-11')).status).toBe(200);
    expect((await of(max, 10)).balanceEndMinutes).toBe(before);
    expect((await save('2026-10')).status).toBe(200);
    expect(await of(max, 10)).toMatchObject({ holidayPaidMinutes: 480, balanceEndMinutes: before - 480 });
    expect(await csv(10)).toEqual(['1420 8', '1430 8', '2700 1']);
    // agreed with this person: time off instead
    const { employment } = await b.user(max);
    await b.db.query(`update zt_users set employment = employment || '{"holidayRule":"time"}' where id = $1`, [max]);
    expect((await of(max, 10)).balanceEndMinutes).toBe(before);
    await b.db.query(`update zt_users set employment = $2 where id = $1`, [max, JSON.stringify(employment)]);
    await b.as(nina);
    expect((await save(null)).status).toBe(401);
  });

  it('an approved month keeps what it was approved with', async () => {
    await work(max, 10, '16:30');
    const before = (await of(max, 10)).balanceEndMinutes;
    await b.as(max);
    expect((await period('submit', 10)).status).toBe(200);
    await b.as(boss);
    expect((await period('approve', 10)).status).toBe(200);
    expect((await save('2026-10')).status).toBe(200);
    expect((await of(max, 10)).balanceEndMinutes).toBe(before);
    expect(await csv(10)).not.toContain('1430 8');
  });

  it('a week that ends in the next month counts what the approved month has paid', async () => {
    const { employment } = await b.user(max);
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1200}' where id = $1`, [max]);
    try {
      expect((await save('2026-10')).status).toBe(200);
      await work(max, 10, '12:30'); // the national holiday too, a Monday whose week ends on 1 November
      expect(await of(max, 10)).toMatchObject({ holidayPaidMinutes: 240 });
      expect((await of(max, 11)).mehrarbeitMinutes).toBe(0);
      await b.as(max);
      expect((await period('submit', 10)).status).toBe(200);
      await b.as(boss);
      expect((await period('approve', 10)).status).toBe(200);
      expect((await save(null)).status).toBe(200);
      expect(await of(max, 10)).toMatchObject({ holidayPaidMinutes: 240 });
      expect((await of(max, 11)).mehrarbeitMinutes).toBe(0);
    } finally {
      await b.db.query(`update zt_users set employment = $2 where id = $1`, [max, JSON.stringify(employment)]);
    }
  });

  it('the workbook tells it apart', async () => {
    await b.entry(max, '2026-10-26', '08:00', '16:30', 30);
    await save('2026-10');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await payrollFiles(b.db, await b.session(boss), 2026, 10)).files.find((f) => f.name.endsWith('.xlsx'))!.content.buffer as ArrayBuffer);
    const ws = wb.getWorksheet('Lohnverrechnung')!;
    const head = (ws.getRow(1).values as string[]).slice(1);
    const row = ws.getRows(2, ws.rowCount - 1)!.find((r) => r.getCell(2).value === 'Max Muster')!;
    expect(['Normalstunden h', 'Feiertagsarbeit h', 'ausbezahlt: Feiertagsarbeit h'].map((h) => row.getCell(head.indexOf(h) + 1).value)).toEqual([0, 8, 8]);
    expect(wb.getWorksheet('Hinweise')!.getSheetValues().join()).toContain('Feiertagsarbeitsentgelt (§ 9 Abs 5 ARG)');
  });
});

describe('files and deletion', () => {
  it('the workbook shows what is paid and what is kept', async () => {
    await work(max, 9, '17:30');
    await decide('split', { pay50: 720 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await payrollFiles(b.db, await b.session(boss), 2026, 9)).files.find((f) => f.name.endsWith('.xlsx'))!.content.buffer as ArrayBuffer);
    const ws = wb.getWorksheet('Lohnverrechnung')!;
    const head = (ws.getRow(1).values as string[]).slice(1);
    const row = ws.getRows(2, ws.rowCount - 1)!.find((r) => r.getCell(2).value === 'Max Muster')!;
    const cell = (h: string) => row.getCell(head.indexOf(h) + 1).value;
    expect([cell('ausbezahlt: ÜSt 50 % h'), cell('als Zeit behalten h'), cell('Zuschlag als Zeit h'), cell('Saldo Monatsende h')]).toEqual([12, 10, 5, 15]);
  });

  it('somebody who leaves: paid overtime is off the account already', async () => {
    const id = await b.addUser('employee', 'Gerda Geht', { endDate: '2026-09-30' }, nina);
    await work(id, 9, '17:30');
    const [l] = await leavingIn(b.db, await b.org(), await listUsers(b.db, (await b.org()).id, { includeInactive: true }), 2026, 9, '2026-10-02');
    expect(l).toMatchObject({ name: 'Gerda Geht', settles: true, balanceMinutes: 0 });
    await b.db.query(`update zt_users set active = false, deleted_at = now() where id = $1`, [id]);
  });

  it('is deleted with the records of its year', async () => {
    const orgId = (await b.org()).id;
    for (const y of [2015, 2026]) {
      await b.db.query(`insert into zt_account_bookings (org_id, user_id, year, month, kind, minutes, reason) values ($1,$2,$3,5,'correction',10,'x')`, [orgId, max, y]);
      await b.db.query(`insert into zt_overtime_decisions (org_id, user_id, year, month, mode) values ($1,$2,$3,5,'time')`, [orgId, max, y]);
    }
    await runRetention(b.db, orgId, { id: boss, email: 'x', ip: null });
    for (const t of ['zt_account_bookings', 'zt_overtime_decisions']) expect((await b.db.query(`select year from ${t}`)).rows).toEqual([{ year: 2026 }]);
  });
});
