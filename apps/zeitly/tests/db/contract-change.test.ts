import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as users from '@/app/api/admin/users/route';
import * as preview from '@/app/api/admin/users/preview/route';
import { changeFrom, contractOn } from '@/domain/contract';
import { DEFAULT_EMPLOYMENT, type Employment } from '@/domain/types';
import { contractVersion } from '@/lib/org';
import { evaluateOrgMonth } from '@/lib/export/common';
import { buildJournalPdf } from '@/lib/export/journal-pdf';
import { buildPayrollXlsx } from '@/lib/export/payroll-xlsx';
import { evaluateUserMonth, openingBalance } from '@/lib/period';
import { approvePeriod } from '@/lib/periods';
import { vacationYear } from '@/lib/vacation';
import ExcelJS from 'exceljs';

let b: Bench;
let owner: string;
const full: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2400, startDate: '2026-09-01', trackingStart: '2026-09-01' };
const part: Employment = { ...full, weeklyMinutes: 1200 };
const save = (id: string, employment: object) => b.call(users.PATCH, { method: 'PATCH', body: { id, employment } });
const month = async (u: string, m: number) => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, m)).summary;

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
  await b.as(owner);
});
afterAll(async () => {
  await b.close();
});

describe('a contract that changes on a day', () => {
  it('leaves open months before that day as they were', async () => {
    const u = await b.addUser('employee', 'Tina Teilzeit', full as never);
    const before = [await month(u, 9), await month(u, 10)].map((s) => [s.targetMinutes, s.balanceEndMinutes]);
    expect((await save(u, changeFrom(full, part, '2026-11-01'))).status).toBe(200);
    expect([await month(u, 9), await month(u, 10)].map((s) => [s.targetMinutes, s.balanceEndMinutes])).toEqual(before);
    const november = await month(u, 11);
    expect(november.targetMinutes).toBe(21 * 240);
    expect(november.balanceStartMinutes).toBe(before[1][1]);
    expect((await openingBalance(b.db, await b.org(), await b.user(u), 2026, 12)).minutes).toBe(november.balanceEndMinutes);
  });

  it('a form that does not know about earlier contracts keeps them; an empty list removes them', async () => {
    const u = await b.addUser('employee', 'Kai Kenntsnicht', changeFrom(full, part, '2026-11-01') as never);
    expect((await save(u, { ...part, vacationDaysPerYear: 26 })).status).toBe(200);
    expect((await b.user(u)).employment).toMatchObject({ vacationDaysPerYear: 26, earlier: [{ until: '2026-10-31', weeklyMinutes: 2400 }] });
    expect((await save(u, { ...part, earlier: [] })).status).toBe(200);
    expect((await month(u, 10)).targetMinutes).toBe(22 * 240);
  });

  it('refuses contracts that are not in order', async () => {
    const u = await b.addUser('employee', 'Uwe Unsortiert', full as never);
    const [x, y] = ['2026-10-31', '2026-09-30'].map((until) => ({ weeklyMinutes: 2400, workDays: [1], gleitzeit: false, allIn: false, until }));
    expect((await save(u, { ...part, earlier: [x, y] })).status).toBe(400);
    expect((await save(u, { ...part, earlier: [{ ...x, until: '2026-02-31' }] })).status).toBe(400);
    expect((await b.user(u)).employment.earlier).toBeUndefined();
  });

  it('an earlier contract without work days has those of the company, as before', async () => {
    const u = await b.addUser('employee', 'Otto Ohnetage', { ...full, workDays: [] } as never);
    const before = (await month(u, 10)).targetMinutes;
    await save(u, changeFrom({ ...full, workDays: [] }, part, '2026-12-01'));
    expect((await month(u, 10)).targetMinutes).toBe(before);
  });

  it('a form opened before the last change does not undo it', async () => {
    const u = await b.addUser('employee', 'Alma Altertab', changeFrom(full, part, '2026-11-01') as never);
    const opened = contractVersion(await b.user(u));
    const patch = (version: string, more: object = {}) => b.call(users.PATCH, { method: 'PATCH', body: { id: u, name: 'Alma Neu', employment: { ...full, earlier: [], ...more }, version } });
    await b.db.query(`update zt_users set employment = employment || '{"telework": true}'::jsonb where id = $1`, [u]);
    expect((await patch(opened)).status).toBe(409);
    expect((await b.user(u)).employment.earlier).toHaveLength(1);
    const saved = await patch(contractVersion(await b.user(u)));
    expect(saved.status).toBe(200);
    // what comes back is good for the next change, and two forms cannot both begin from it
    expect((await Promise.all([patch(saved.body.version, { hourlyCost: 20 }), patch(saved.body.version, { hourlyCost: 30 })])).map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('the preview counts with the day as well', async () => {
    const u = await b.addUser('employee', 'Vera Vorschau', full as never);
    const show = async (employment: object) => (await b.call(preview.POST, { body: { id: u, employment } })).body;
    const future = await show(changeFrom(full, part, '2099-01-01'));
    expect(future.after).toBe(future.before);
    const always = await show(part);
    expect(always.after).toBeGreaterThan(always.before);
  });

  it('approved months stay as they were approved, whatever the day', async () => {
    const u = await b.addUser('employee', 'Fritz Freigabe', full as never);
    await approvePeriod(b.db, await b.session(owner), { id: null, email: 'test', ip: null }, u, 2026, 9);
    const before = (await month(u, 9)).targetMinutes;
    await save(u, changeFrom(full, part, '2026-09-10'));
    expect((await month(u, 9)).targetMinutes).toBe(before);
    expect((await month(u, 10)).targetMinutes).toBe(22 * 240);
  });

  it('time journal, payroll file and vacation use the contract of the time', async () => {
    const three = { ...part, workDays: [1, 2, 3] };
    const u = await b.addUser('employee', 'Mona Monatsmitte', changeFrom(full, three, '2026-10-15') as never);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-10-12','2026-10-23','vacation','approved')`, [b.orgId, u]);
    const data = await evaluateOrgMonth(b.db, await b.session(owner), 2026, 10);
    const mine = data.employees.find((e) => e.user.id === u)!;
    expect(contractOn(mine.employment, '2026-10-01').weeklyMinutes).toBe(2400);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildPayrollXlsx(await b.org(), data)).buffer as ArrayBuffer);
    const rows: string[][] = [];
    wb.getWorksheet('Lohnverrechnung')!.eachRow((r) => rows.push((r.values as unknown[]).slice(1).map((c) => String(c ?? ''))));
    expect(rows.find((r) => r.some((c) => c === 'Mona Monatsmitte'))).toContain('20');
    expect((await vacationYear(b.db, await b.org(), await b.user(u), 2026, '2026-12-01')).taken).toBe(6);
    const pdf = await pdfText(await buildJournalPdf([mine] as never));
    expect(pdf).toContain('40:00 h, ab 15.10.');
  });

  it('two weeks in turn: saved for one person, and the month, the leave and the papers go by them', async () => {
    const weeks = { since: '2024-01-01', first: { 1: 540, 2: 540, 3: 540, 4: 540, 5: 360 }, second: { 1: 540, 2: 540, 3: 540, 4: 540 } };
    const u = await b.addUser('employee', 'Bert Baustelle', full as never);
    const turn = { ...full, weeklyMinutes: 2340, vacationDaysPerYear: 22.5, weeks };
    expect((await save(u, { ...turn, targetMode: 'plan' })).status).toBe(400);
    expect((await save(u, { ...turn, weeklyMinutes: 2400 })).status).toBe(400);
    expect((await save(u, changeFrom(full, turn, '2026-11-02'))).status).toBe(200);
    const fridays = (await month(u, 11)).days.filter((d) => d.weekday === 5).map((d) => d.targetMinutes);
    expect([fridays, (await month(u, 10)).targetMinutes]).toEqual([fridays[0] ? [360, 0, 360, 0] : [0, 360, 0, 360], 22 * 480]);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-09','2026-11-22','vacation','approved')`, [b.orgId, u]);
    expect((await vacationYear(b.db, await b.org(), await b.user(u), 2026, '2026-12-01')).taken).toBe(9);
    const data = await evaluateOrgMonth(b.db, await b.session(owner), 2026, 11);
    const mine = data.employees.find((e) => e.user.id === u)!;
    expect([mine.summary.overtimeMinutes, mine.summary.mehrarbeitMinutes]).toEqual([0, 0]);
    expect(await pdfText(await buildJournalPdf([mine] as never))).toContain('39:00 h im Schnitt');
  });
});
