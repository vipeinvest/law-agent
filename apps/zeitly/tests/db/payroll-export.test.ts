import { inflateSync } from 'node:zlib';
import fontkit from '@pdf-lib/fontkit';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as payroll from '@/app/api/export/payroll/route';
import { evaluateOrgMonth } from '@/lib/export/common';
import { buildJournalPdf } from '@/lib/export/journal-pdf';
import { buildPayrollCsv, buildPayrollXlsx } from '@/lib/export/payroll-xlsx';
import { payrollCodes, wageRows } from '@/lib/export/wages';
import { buildPersonnelSheetPdf } from '@/lib/export/personnel-pdf';
import type { ProfileRow } from '@/lib/repo-v2';

let b: Bench;
let office: string;
let lukas: string;
beforeAll(async () => {
  b = await createBench();
  office = await b.addUser('payroll', 'Lena Lohn');
  lukas = await b.addUser('employee', 'Lukas Šimić', { startDate: '2026-01-01', endDate: '2026-10-31', trackingStart: '2026-10-01' });
  for (const d of [26, 27, 28, 29, 30]) await b.entry(lukas, `2026-10-${d}`, '08:00', '16:30', 30);
  await b.entry(lukas, '2026-10-31', '08:00', '14:00');
  await b.entry(lukas, '2026-10-12', '08:00', '12:00');
  await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, type) values ($1,$2,'2026-10-13','2026-10-13T06:00Z','2026-10-13T08:00Z','travel'), ($1,$2,'2026-10-17','2026-10-17T06:00Z','2026-10-17T10:00Z','oncall')`, [b.orgId, lukas]);
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-10-14','2026-10-14','other','approved')`, [b.orgId, lukas]);
  await b.db.query(`update zt_users set active = false where id = $1`, [lukas]);
  await b.as(office);
});
afterAll(async () => {
  await b.close();
});
const month = async (m: number) => evaluateOrgMonth(b.db, await b.session(office), 2026, m);
const sheet = async (file: Uint8Array, name: string) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file.buffer as ArrayBuffer);
  const rows: string[][] = [];
  wb.getWorksheet(name)!.eachRow((r) => rows.push((r.values as unknown[]).slice(1).map((c) => String(c ?? ''))));
  return rows;
};

describe('payroll export', () => {
  it('has somebody who left, with the overtime of the last week in the last month', async () => {
    const r = await b.call(payroll.GET, { method: 'GET', url: '/api/export/payroll?year=2026&month=10&format=csv' });
    expect(r.status).toBe(200);
    const [oct, nov] = [await month(10), await month(11)];
    const s = oct.employees.find((e) => e.user.id === lukas)!.summary;
    expect([s.overtimeMinutes, s.overtime50Minutes, s.workedMinutes]).toEqual([360, 360, 5 * 480 + 360 + 240 + 120]);
    expect(nov.employees.map((e) => e.user.id)).not.toContain(lukas);
    const [head, row] = await sheet(await buildPayrollXlsx(await b.org(), oct), 'Lohnverrechnung');
    expect(row[head.indexOf('Austritt')]).toBe('31.10.2026');
  });
  it('the hours of a free contract are normal ones, and the file says what they are', async () => {
    const [head0] = await sheet(await buildPayrollXlsx(await b.org(), await month(9)), 'Lohnverrechnung');
    expect(head0).not.toContain('Freier Vertrag');
    const kim = await b.addUser('employee', 'Kim Kurs', { startDate: '2026-09-01', trackingStart: '2026-09-01', weeklyMinutes: 0, vacationDaysPerYear: 0, freelance: true });
    for (const d of ['07', '09', '14']) await b.entry(kim, `2026-09-${d}`, '18:00', '20:00');
    const data = await month(9);
    const [head, ...rows] = await sheet(await buildPayrollXlsx(await b.org(), data), 'Lohnverrechnung');
    const row = rows.find((r) => r[head.indexOf('Name')] === 'Kim Kurs')!;
    expect(['Freier Vertrag', 'Ist h', 'Normalstunden h', 'Mehrarbeit h', 'Überstunden gesamt h', 'Saldo Monatsende h'].map((h) => row[head.indexOf(h)])).toEqual(['ja', '6', '6', '0', '0', '0']);
    await b.db.query(`update zt_users set active = false, employment = employment || '{"endDate":"2026-09-30"}' where id = $1`, [kim]);
  });
  it('names absences from the first to the last day, and who is new, leaves or has another contract', async () => {
    const vera = await b.addUser('employee', 'Vera Vertrag', { startDate: '2026-03-01', trackingStart: '2026-03-01', weeklyMinutes: 1200, workDays: [1, 2, 3, 4], earlier: [{ until: '2026-06-14', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5] }] });
    const away = (from: string, to: string, type = 'sick', half = false, status = 'approved') => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, half_day, note) values ($1,$2,$3,$4,$5,$6,$7,'geheim')`, [b.orgId, vera, from, to, type, status, half]);
    // one illness in two records, begun in May; half a day and another type stay on their own, requests stay out
    await away('2026-05-28', '2026-06-01');
    await away('2026-06-02', '2026-06-03');
    await away('2026-06-04', '2026-06-04', 'sick', true);
    await away('2026-06-29', '2026-07-10', 'vacation');
    await away('2026-06-22', '2026-06-23', 'vacation', false, 'requested');
    await away('2026-07-20', '2026-07-21', 'sick');
    const file = async (m: number) => {
      const { res } = await b.call(payroll.GET, { method: 'GET', url: `/api/export/payroll?year=2026&month=${m}&users=${vera}` });
      return new Uint8Array(await res.arrayBuffer());
    };
    const june = await file(6);
    const rows = (await sheet(june, 'Abwesenheiten')).slice(1).map((r) => r.slice(1));
    expect(rows).toEqual([
      ['Vera Vertrag', 'Krankenstand', '28.5.2026', '3.6.2026', '7', ''],
      ['Vera Vertrag', 'Krankenstand', '4.6.2026', '4.6.2026', '1', 'ja'],
      ['Vera Vertrag', 'Urlaub', '29.6.2026', '10.7.2026', '12', ''],
    ]);
    expect((await sheet(june, 'Änderungen')).slice(1).map((r) => r.slice(1))).toEqual([['Vera Vertrag', '15.6.2026', 'Vertrag geändert', '40:00 h, Mo–Fr', '20:00 h, Mo–Do']]);
    expect((await sheet(await file(3), 'Änderungen')).slice(1).map((r) => r.slice(1))).toEqual([['Vera Vertrag', '1.3.2026', 'Eintritt', '', '40:00 h, Mo–Fr']]);
    expect((await sheet(await buildPayrollXlsx(await b.org(), await month(10)), 'Änderungen')).slice(1).map((r) => r.slice(1, 4))).toEqual([['Lukas Šimić', '31.10.2026', 'Austritt']]);
  });
  it('import sheet and CSV hold the same rows; the pay rows add up to the hours worked', async () => {
    const [org, data] = [await b.org(), await month(10)];
    const csv = buildPayrollCsv(org, data).replace('\uFEFF', '').split('\r\n').map((l) => l.replace(/(\d),(\d)/g, '$1.$2').split(';'));
    const xlsx = await sheet(await buildPayrollXlsx(org, data), 'Lohnarten-Import');
    expect(xlsx.slice(1)).toEqual(csv.slice(1));
    const rows = Object.fromEntries(wageRows(org, data).map((r) => [r.code, r]));
    expect(['1000', '1050', '1100', '1200'].reduce((sum, c) => sum + (rows[c]?.qty ?? 0), 0)).toBe(52);
    expect(rows['1300']).toMatchObject({ qty: 2, label: 'davon Reisezeit (enthalten)' });
    expect([rows['1500'].qty, rows['2800'].qty]).toEqual([4, 1]);
  });
  it('a new wage type does not take a code the company uses already', async () => {
    const org = await b.org();
    const codes = payrollCodes({ ...org, settings: { ...org.settings, payrollCodes: { night: { code: '1500', label: 'Nacht' } } } });
    expect([codes.night.code, codes.oncall.code]).toEqual(['1500', '']);
  });
});

/** What the fonts in the PDF hold: letters by their tables for copying text, and how many of the glyphs have no outline. */
function fonts(pdf: Uint8Array): { letters: string; empty: number } {
  const raw = Buffer.from(pdf);
  const out = { letters: '', empty: 0 };
  for (let i = raw.indexOf('stream'); i >= 0; i = raw.indexOf('stream', i + 6)) {
    let start = i + 6;
    while (raw[start] === 13 || raw[start] === 10) start++;
    let data: Buffer;
    try {
      data = inflateSync(raw.subarray(start, raw.indexOf('endstream', start)));
    } catch {
      continue; // not a compressed stream
    }
    if (data.includes('beginbfchar')) for (const m of data.toString('latin1').matchAll(/<[0-9a-f]+>\s*<([0-9a-f]{4})>/gi)) out.letters += String.fromCharCode(parseInt(m[1], 16));
    if (data.readUInt32BE(0) !== 0x00010000 && data.toString('latin1', 0, 4) !== 'true') continue;
    const font = fontkit.create(data);
    for (let g = 0; g < font.numGlyphs; g++) if (!font.getGlyph(g).path.toSVG()) out.empty++;
  }
  return out;
}

describe('PDF files', () => {
  it('print the letters of European names', async () => {
    const data = await month(10);
    data.employees[0].user.name = 'Želimir Šimić-Đokić';
    const { letters, empty } = fonts(await buildJournalPdf(data.employees));
    for (const c of 'ŽŠćĐ→') expect(letters, c).toContain(c);
    expect(empty).toBe(2); // the space in both weights
  });
  it('the personnel sheet goes on to the next page when it is long', async () => {
    const user = await b.user(lukas);
    const profile = { data: { person: { firstName: 'İlker', lastName: 'Őry-Żółć', birthDate: '1990-01-01' }, contact: { street: 'Długa 1' }, employment: { jobTitle: 'Leitung Produktion und Qualitätssicherung Frühschicht '.repeat(3), previousServiceNote: 'x'.repeat(300) }, tax: { children: Array.from({ length: 30 }, (_, i) => ({ name: `Kind ${i}`, birthDate: '2020-01-01' })) } }, consents: {}, validation: [], completeness: 80, submitted_at: null } as unknown as ProfileRow;
    const pdf = await buildPersonnelSheetPdf(await b.org(), user, profile, []);
    const { letters, empty } = fonts(pdf);
    for (const c of 'İŐŻłć') expect(letters, c).toContain(c);
    expect(empty).toBe(2);
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(3);
  });
});
