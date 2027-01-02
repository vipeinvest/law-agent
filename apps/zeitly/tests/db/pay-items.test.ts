import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as api from '@/app/api/admin/pay-items/route';
import * as payroll from '@/app/api/export/payroll/route';
import * as periods from '@/app/api/periods/route';
import { payrollMonth } from '@/lib/export/common';
import { payrollFiles } from '@/lib/export/payroll-files';
import { firmFiles, firmMonth, markFirms } from '@/lib/firms';
import { latePayItems, payItems } from '@/lib/pay-items';

let b: Bench;
let boss: string;
let nina: string;
let lena: string;
let max: string;
let eva: string;
beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Bernd Boss', { recordsTime: false });
  nina = await b.addUser('manager', 'Nina Lead', { recordsTime: false });
  lena = await b.addUser('payroll', 'Lena Lohn');
  max = await b.addUser('employee', 'Max Muster', { recordsTime: false }, nina);
  eva = await b.addUser('employee', 'Eva Ende', { recordsTime: false, endDate: '2026-10-15' }, nina);
  await b.db.query(`update zt_users set personnel_no = 'P-7' where id = $1`, [max]);
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_pay_items', 'zt_payroll_reports', 'zt_periods', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await b.as(boss);
});

const add = (userIds: string[], label: string, qty: number, more: object = {}, month = 10) => b.call(api.POST, { body: { action: 'add', year: 2026, month, userIds, label, qty, unit: 'eur', ...more } });
const copy = (month: number) => b.call(api.POST, { body: { action: 'copy', year: 2026, month } });
const of = async (month: number, who = boss) => (await payItems(b.db, await b.session(who), 2026, month)).map((i) => `${i.name} ${i.label} ${i.qty} ${i.unit}${i.reported ? ' ✓' : ''}`);
const late = async (month = 11, who = boss) => (await latePayItems(b.db, await b.session(who), { year: 2026, month })).map((i) => `${i.month} ${i.label}`);
const csv = async (month: number, format = 'csv') => (await (await b.call(payroll.GET, { method: 'GET', url: `/x?year=2026&month=${month}&format=${format}` })).res.text()).replace('\uFEFF', '').split(/\r?\n/).slice(1).filter(Boolean);
const handOver = async (month: number, who = boss) => {
  const f = await payrollFiles(b.db, await b.session(who), 2026, month);
  return b.call(periods.POST, { body: { action: 'export', year: 2026, month, periods: f.approvals, items: f.items } });
};

describe('bonuses and allowances', () => {
  it('stand in the files of payroll, for people who record no time as well', async () => {
    expect((await add([max], ' Prämie ', 150.5, { code: '4100' })).body).toEqual({ count: 1 });
    await add([max], 'Kilometer', 120, { unit: 'km' });
    await add([max], 'Essen', -30);
    const all = ['P-7;Max Muster;2026-10;4100;Prämie;150,5;Euro', 'P-7;Max Muster;2026-10;;Kilometer;120;Kilometer', 'P-7;Max Muster;2026-10;;Essen;-30;Euro'];
    expect(await csv(10)).toEqual(all);
    await b.as(lena);
    expect(await csv(10)).toEqual(all);
    const file = (await payrollFiles(b.db, await b.session(lena), 2026, 10)).files[0];
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.content.buffer as ArrayBuffer);
    expect(wb.getWorksheet('Zulagen und Prämien')!.getRow(2).values).toEqual([undefined, 'P-7', 'Max Muster', '2026-10', '4100', 'Prämie', 150.5, 'Euro', '']);
    expect(wb.getWorksheet('Lohnarten-Import')!.rowCount).toBe(4);
  });
  it('stand with the hours of a person', async () => {
    const zoe = await b.addUser('employee', 'Zoe Zeit', { startDate: '2026-10-01', trackingStart: '2026-10-01' }, nina);
    await add([zoe], 'Prämie', 10);
    await add([max], 'Prämie', 20);
    const rows = await csv(10);
    expect(rows.filter((r) => r.includes('Zoe')).at(-1)).toMatch(/;Zoe Zeit;2026-10;;Prämie;10;Euro$/);
    expect(rows.at(-1)).toContain('Max Muster');
    await b.db.query(`delete from zt_users where id = $1`, [zoe]);
  });
  it('are for admins to enter and for payroll to read', async () => {
    await add([max], 'Prämie', 100);
    const id = (await payItems(b.db, await b.session(boss), 2026, 10))[0].id;
    for (const who of [lena, nina, max]) {
      await b.as(who);
      expect((await add([max], 'Mehr', 1)).status).toBe(401);
      expect((await copy(11)).status).toBe(401);
      expect((await b.call(api.DELETE, { method: 'DELETE', body: { id } })).status).toBe(401);
    }
    expect([await of(10, lena), await of(10, nina)]).toEqual([['Max Muster Prämie 100 eur'], []]);
    await b.as(nina);
    expect(await csv(10)).toEqual([]);
    // a manager who hands the month over does not hand over what the own files do not hold
    await b.call(periods.POST, { body: { action: 'export', year: 2026, month: 10, periods: [], items: [id] } });
    expect(await of(10)).toEqual(['Max Muster Prämie 100 eur']);
  });
  it('need a contract in the month, an amount and the own company', async () => {
    expect((await add([eva], 'Prämie', 5)).status).toBe(200);
    expect((await add([eva], 'Prämie', 5, {}, 11)).status).toBe(400);
    expect((await add([max, eva], 'Prämie', 5, {}, 11)).status).toBe(400);
    expect((await add([lena], 'Prämie', 5)).status).toBe(400);
    expect((await add([max], 'Prämie', 0)).status).toBe(400);
    expect((await add([max], 'Prämie', 0.001)).status).toBe(400);
    expect((await add([max], '  ', 5)).status).toBe(400);
    expect(await of(11)).toEqual([]);
  });
  it('can be taken over from the month before, once', async () => {
    await add([max, eva], 'Zulage', 40, { code: '4200' });
    await add([max], 'Prämie', 100);
    await add([max], 'prämie', 70, {}, 11);
    expect((await Promise.all([copy(11), copy(11)])).map((r) => [r.body.count, r.body.left].join()).sort()).toEqual(['0,3', '1,2']);
    expect(await of(11)).toEqual(['Max Muster prämie 70 eur', 'Max Muster Zulage 40 eur']);
  });
  it('stay once payroll has them, and what comes later goes along with the next files', async () => {
    await add([max], 'Prämie', 100);
    expect(await late()).toEqual([]);
    expect((await handOver(10)).body).toMatchObject({ count: 0, items: 1 });
    const [item] = await payItems(b.db, await b.session(boss), 2026, 10);
    expect(item.reported).toBe(true);
    const gone = await b.call(api.DELETE, { method: 'DELETE', body: { id: item.id } });
    expect([gone.status, gone.body.error]).toEqual([409, 'Das hat die Lohnverrechnung schon. Bitte mit einem zweiten Eintrag mit Minus ausgleichen.']);
    await add([max], 'Prämie', -100);
    expect([await late(10), await late()]).toEqual([[], ['10 Prämie']]);
    // the month itself holds all of it, with a word on what payroll has
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await payrollFiles(b.db, await b.session(boss), 2026, 10)).files[0].content.buffer as ArrayBuffer);
    expect([2, 3].map((n) => wb.getWorksheet('Zulagen und Prämien')!.getRow(n).getCell(8).value)).toEqual(['schon gemeldet', '']);
    expect(await csv(10, 'corrections')).toEqual([]);
    await add([max], 'Neu', 7, {}, 11);
    const files = await payrollFiles(b.db, await b.session(lena), 2026, 11);
    expect(files.files.map((f) => f.name.split('_')[0])).toEqual(['Lohnverrechnung', 'Lohnarten', 'Korrekturen']);
    expect(await csv(11)).toEqual(['P-7;Max Muster;2026-11;;Neu;7;Euro']);
    expect(await csv(11, 'corrections')).toEqual(['P-7;Max Muster;2026-10;;Prämie;-100;Euro']);
    expect((await handOver(11)).body).toMatchObject({ items: 2 });
    expect(await late()).toEqual([]);
    expect(await csv(11, 'corrections')).toEqual([]);
    // months before the ones handed over, and months nothing was handed over for
    await add([max], 'Alt', 3, {}, 9);
    expect(await late(12)).toEqual(['9 Alt']);
    await add([max], 'Dezember', 3, {}, 12);
    expect((await latePayItems(b.db, await b.session(boss), { year: 2027, month: 1 })).map((i) => i.label)).toEqual(['Alt', 'Dezember']);
  });
  it('are not late in a company that never marks a month', async () => {
    await add([max], 'Prämie', 100);
    expect(await late()).toEqual([]);
  });
  it('are named when they were removed or handed over since the files were made', async () => {
    await add([max], 'Prämie', 100);
    await add([max], 'Zulage', 5);
    const f = await payrollFiles(b.db, await b.session(boss), 2026, 10);
    await b.call(api.DELETE, { method: 'DELETE', body: { id: f.items[0] } });
    const mark = () => b.call(periods.POST, { body: { action: 'export', year: 2026, month: 10, periods: [], items: f.items } });
    expect((await mark()).body).toEqual({ count: 0, skipped: 0, items: 1, gone: 1, again: 0 });
    expect((await mark()).body).toEqual({ count: 0, skipped: 0, items: 0, gone: 1, again: 1 });
  });
  it('are entered once when the answer got lost, and can be countered whatever became of the person', async () => {
    const request = randomUUID();
    for (const _ of [1, 2]) expect((await add([max, eva], 'Prämie', 100, { request })).status).toBe(200);
    expect(await of(10)).toEqual(['Eva Ende Prämie 100 eur', 'Max Muster Prämie 100 eur']);
    await handOver(10);
    await b.db.query(`update zt_users set active = false, role = 'payroll' where id = $1`, [max]);
    expect((await add([max], 'Prämie', -100)).status).toBe(200);
    expect((await add([max], 'Prämie', -100, {}, 11)).status).toBe(400);
    await b.db.query(`update zt_users set active = true, role = 'employee' where id = $1`, [max]);
  });
  it('are named when they came in after the files were made', async () => {
    await add([max], 'Prämie', 100);
    const f = await payrollFiles(b.db, await b.session(boss), 2026, 10);
    await add([max], 'Neu', 7);
    const r = await b.call(periods.POST, { body: { action: 'export', year: 2026, month: 10, periods: f.approvals, items: f.items } });
    expect(r.body).toMatchObject({ items: 1, added: 1 });
    expect(await of(10)).toEqual(['Max Muster Prämie 100 eur ✓', 'Max Muster Neu 7 eur']);
  });
  it('can be removed until then, both in the log', async () => {
    await add([max], 'Prämie', 100);
    const [item] = await payItems(b.db, await b.session(boss), 2026, 10);
    expect((await b.call(api.DELETE, { method: 'DELETE', body: { id: item.id } })).status).toBe(200);
    expect((await b.call(api.DELETE, { method: 'DELETE', body: { id: item.id } })).status).toBe(404);
    expect((await b.db.query<{ action: string }>(`select action from zt_audit_log where action like 'pay_item%' order by id`)).rows.map((r) => r.action)).toEqual(['pay_item.create', 'pay_item.delete']);
  });
  it('make a company ready for the tax advisor with several of them', async () => {
    const s = await b.session(lena);
    const account = { user: s.user, org: s.org, isNew: false };
    expect((await firmMonth(b.db, account, 2026, 10)).state).toBe('none');
    await add([max], 'Prämie', 100);
    const m = await firmMonth(b.db, account, 2026, 10);
    expect([m.state, m.items.length]).toEqual(['ready', 1]);
    const { approvals } = await firmFiles(b.db, s, [lena], 2026, 10, null);
    expect(await markFirms(b.db, s, null, { year: 2026, month: 10 }, approvals)).toMatchObject({ items: 1, gone: 0 });
    expect((await firmMonth(b.db, account, 2026, 10)).items).toEqual([]);
    expect((await payrollMonth(b.db, s, 2026, 10)).items).toHaveLength(1);
  });
});
