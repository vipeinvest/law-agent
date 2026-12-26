import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as absenceById from '@/app/api/absences/[id]/route';
import * as orgRoute from '@/app/api/admin/org/route';
import * as projectsRoute from '@/app/api/admin/projects/route';
import * as reviewRoute from '@/app/api/admin/review/route';
import * as usersRoute from '@/app/api/admin/users/route';
import * as entries from '@/app/api/entries/route';
import * as journal from '@/app/api/export/journal/route';
import * as payroll from '@/app/api/export/payroll/route';
import * as send from '@/app/api/export/send/route';
import * as periods from '@/app/api/periods/route';
import * as v1 from '@/app/api/v1/[...path]/route';
import { addDays, isoWeekday } from '@/domain/time';
import { createApiKey } from '@/lib/apikeys';
import { evaluateOrgMonth } from '@/lib/export/common';
import { getLastMails } from '@/lib/mail';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let owner: string;
let admin: string;
let manager: string;
let apiKey: string;
beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
  admin = await b.addUser('admin', 'Manu Admin');
  manager = await b.addUser('manager', 'Nina Leitung');
  apiKey = (await createApiKey(b.db, b.orgId, 'Test', ['read:payroll'], { id: owner, email: null })).key;
});
afterAll(async () => {
  await b.close();
});

const workdays = (from: string, to: string, skip: string[] = []) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isoWeekday(d) <= 5 && !skip.includes(d)) out.push(d);
  return out;
};
const period = (body: Record<string, unknown>) => b.call(periods.POST, { body });
async function approve(userId: string, year: number, month: number, by = owner) {
  await b.as(by);
  const r = await period({ action: 'approve', gapsSeen: true, year, month, userId });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.period;
}
/** October 2026 with Ist 187, Soll 176, Gutschrift 8 (26.10.), Saldo +19. */
async function october(userId: string, projectId: string | null = null) {
  const days = workdays('2026-10-01', '2026-10-31', ['2026-10-26']);
  for (const [i, d] of days.entries()) await b.entry(userId, d, '08:00', i < 19 ? '17:30' : '16:30', 30, projectId);
}

/** Everything that shows or exports a month, reduced to comparable values. */
async function everyView(userId: string, year: number, month: number) {
  const [org, user] = [await b.org(), await b.user(userId)];
  const { summary } = await evaluateUserMonth(b.db, org, user, year, month);
  await b.as(admin);
  const q = `year=${year}&month=${month}`;
  const xlsx = async (format: string) => {
    const r = await b.call(payroll.GET, { url: `/api/export/payroll?${q}&format=${format}&users=${userId}` });
    expect(r.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await r.res.arrayBuffer());
    const rows: Record<string, unknown[]> = {};
    wb.eachSheet((ws) => {
      if (ws.name !== 'Hinweise') rows[ws.name] = ws.getSheetValues().slice(1) as unknown[];
    });
    return JSON.parse(JSON.stringify(rows));
  };
  const csv = await (await b.call(payroll.GET, { url: `/api/export/payroll?${q}&format=csv&users=${userId}` })).res.text();
  const pdfRes = await b.call(journal.GET, { url: `/api/export/journal?${q}&userId=${userId}` });
  const strip = (t: string) => t.replace(/erstellt \S+ \S+/g, '');
  const pdf = strip(await pdfText(new Uint8Array(await pdfRes.res.arrayBuffer())));
  const api = await b.call(v1.GET, { url: `/api/v1/payroll/${year}/${month}`, params: { path: ['payroll', String(year), String(month)] }, headers: { authorization: `Bearer ${apiKey}` } });
  expect(api.status, JSON.stringify(api.body)).toBe(200);
  const review = await b.call(reviewRoute.GET, { url: `/api/admin/review?userId=${userId}&${q}&ai=0` });
  const orgMonth = await evaluateOrgMonth(b.db, await b.session(admin), year, month, [userId]);
  return { summary, orgSummary: orgMonth.employees[0].summary, xlsx: await xlsx('xlsx'), projects: await xlsx('projects'), csv, pdf, api: api.body.data.find((x: { userId: string }) => x.userId === userId), review: review.body.text };
}

describe('an approved month keeps its figures', () => {
  it('page data, XLSX, CSV, PDF, API and review stay identical after contract, rule, project and name changes', async () => {
    const lukas = await b.addUser('employee', 'Lukas Test', { startDate: '2026-10-01' }, manager);
    await b.as(admin);
    const project = (await b.call(projectsRoute.POST, { body: { code: 'SHOP', name: 'Online-Shop', costCenter: 'KST-1' } })).body.project.id as string;
    await october(lukas, project);
    await approve(lukas, 2026, 10);
    const before = await everyView(lukas, 2026, 10);
    expect(before.summary.workedMinutes).toBe(187 * 60);
    expect(before.summary.targetMinutes).toBe(176 * 60);
    expect(before.summary.balanceEndMinutes).toBe(19 * 60);
    expect(before.pdf).toContain('+19:00');
    expect(before.pdf).toContain('SHOP');

    await b.as(admin);
    const emp = (await b.user(lukas)).employment;
    expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id: lukas, name: 'Lukas Neu', personnelNo: 'X-9', employment: { ...emp, weeklyMinutes: 1800, allIn: true, recordMode: 'duration_only' } } })).status).toBe(200);
    expect((await b.call(orgRoute.PATCH, { method: 'PATCH', body: { legalName: 'Neue Probe GmbH', timeZone: 'Europe/London', rules: { normalDailyMinutes: 420, minBreakMinutes: 45, extraHolidays: { '10-05': 1 } } } })).status).toBe(200);
    expect((await b.call(projectsRoute.POST, { body: { id: project, code: 'WEB', name: 'Webshop neu', costCenter: 'KST-2' } })).status).toBe(200);
    const after = await everyView(lukas, 2026, 10);
    expect(after).toEqual(before);

    // the months after it use the new contract
    const nov = await evaluateUserMonth(b.db, await b.org(), await b.user(lukas), 2026, 11);
    expect(nov.summary.targetMinutes).toBe(21 * 6 * 60);
    expect(nov.summary.balanceStartMinutes).toBe(19 * 60);
    await b.db.query(`update zt_orgs set settings = '{"normalWeeklyMinutes":2400}', time_zone = 'Europe/Vienna', legal_name = 'Probe GmbH' where id = $1`, [b.orgId]);
  });

  it('the mail export and an exported month use the approved figures too', async () => {
    const u = await b.addUser('employee', 'Mira Mail', { startDate: '2026-10-01' });
    await october(u);
    await approve(u, 2026, 10);
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1800}' where id = $1`, [u]);
    await b.as(admin);
    expect((await b.call(send.POST, { body: { year: 2026, month: 10 } })).status).toBe(200);
    const mail = getLastMails()[0];
    expect(mail.text).toContain('Mira Mail');
    expect(mail.text).toMatch(/Mira Mail[^\n]*Ist 187:00 h, Soll 176:00 h[^\n]*Saldo \+19:00 h/);
    const { period: p, summary } = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 10);
    expect(p?.status).toBe('exported');
    expect(summary.targetMinutes).toBe(176 * 60);
  });

  it('cost rates are not copied into the frozen month and the snapshot is not sent to the browser', async () => {
    const u = await b.addUser('employee', 'Kosta Satz', { startDate: '2026-10-01', hourlyCost: 42 });
    const row = await approve(u, 2026, 10);
    expect(row).not.toHaveProperty('snapshot');
    const { rows } = await b.db.query<{ s: string }>(`select snapshot::text as s from zt_periods where user_id = $1`, [u]);
    expect(rows[0].s).toContain('weeklyMinutes');
    expect(rows[0].s).not.toContain('hourlyCost');
  });

  it('a second approval is refused and changes nothing', async () => {
    const u = await b.addUser('employee', 'Zora Zweimal', { startDate: '2026-10-01' }, manager);
    await october(u);
    await approve(u, 2026, 10);
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1800}' where id = $1`, [u]);
    await b.as(manager);
    const again = await period({ action: 'approve', gapsSeen: true, year: 2026, month: 10, userId: u });
    expect(again.status).toBe(409);
    expect(again.body.error).toContain('bereits freigegeben');
    expect((await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 10)).summary.targetMinutes).toBe(176 * 60);
  });
});

describe('balance carry-over', () => {
  /** All working days of the month with 8 h (holidays stay free). */
  async function plainMonth(userId: string, from: string, to: string, holidays: string[]) {
    for (const d of workdays(from, to, holidays)) await b.entry(userId, d, '08:00', '16:30', 30);
  }

  it('a corrected September carries over behind the approved October', async () => {
    const u = await b.addUser('employee', 'Kora Korrektur');
    await plainMonth(u, '2026-09-01', '2026-09-30', []);
    await plainMonth(u, '2026-10-01', '2026-10-31', ['2026-10-26']);
    await b.entry(u, '2026-10-03', '08:00', '16:00'); // October +8:00
    await approve(u, 2026, 9);
    await approve(u, 2026, 10);
    const month = async (m: number) => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, m)).summary;
    expect((await month(11)).balanceStartMinutes).toBe(480);
    expect((await month(11)).balanceCorrectionMinutes ?? 0).toBe(0);

    await b.as(admin);
    expect((await period({ action: 'reopen', year: 2026, month: 9, userId: u, reason: 'Nachtrag 5.9.' })).status).toBe(200);
    expect((await b.call(entries.POST, { body: { userId: u, date: '2026-09-05', start: '08:00', end: '13:00', breakMinutes: 0 } })).status).toBe(201);
    await approve(u, 2026, 9);
    expect((await month(9)).balanceEndMinutes).toBe(300);
    // October keeps the approved figures
    expect((await month(10)).balanceStartMinutes).toBe(0);
    expect((await month(10)).balanceEndMinutes).toBe(480);
    // November opens at 5 + 8 and names the difference
    expect((await month(11)).balanceStartMinutes).toBe(780);
    expect((await month(11)).balanceCorrectionMinutes).toBe(300);
    // December only continues November
    expect((await month(12)).balanceStartMinutes).toBe((await month(11)).balanceEndMinutes);
    expect((await month(12)).balanceCorrectionMinutes ?? 0).toBe(0);

    // the correction stays visible in the documents of November and is not counted twice later
    await approve(u, 2026, 11);
    expect((await month(11)).balanceCorrectionMinutes).toBe(300);
    expect((await month(12)).balanceStartMinutes).toBe((await month(11)).balanceEndMinutes);
    expect((await month(12)).balanceCorrectionMinutes ?? 0).toBe(0);
    await b.as(admin);
    const pdf = await pdfText(new Uint8Array(await (await b.call(journal.GET, { url: `/api/export/journal?year=2026&month=11&userId=${u}` })).res.arrayBuffer()));
    expect(pdf).toMatch(/Korrektur Vormonate[^\n]*\n\+5:00/);
  });

  it('the opening balance does not move while the reopened month is being submitted and approved again', async () => {
    const u = await b.addUser('employee', 'Rita Reihe');
    await plainMonth(u, '2026-09-01', '2026-09-30', []);
    await b.entry(u, '2026-09-05', '08:00', '09:00'); // +1:00
    await plainMonth(u, '2026-10-01', '2026-10-31', ['2026-10-26']);
    await approve(u, 2026, 9);
    await approve(u, 2026, 10);
    const nov = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 11)).summary.balanceStartMinutes;
    expect(await nov()).toBe(60);
    await b.as(admin);
    await period({ action: 'reopen', year: 2026, month: 9, userId: u, reason: 'Prüfung' });
    expect(await nov()).toBe(60);
    await b.as(u);
    expect((await period({ action: 'submit', year: 2026, month: 9, note: 'Nur ein Teil gebucht' })).status).toBe(200);
    expect(await nov()).toBe(60);
    await approve(u, 2026, 9);
    expect(await nov()).toBe(60);
  });

  it('a contract change does not touch the balance carried over from approved months', async () => {
    const u = await b.addUser('employee', 'Vera Vertrag');
    await plainMonth(u, '2026-10-01', '2026-10-31', ['2026-10-26']); // September stays open and empty: -176:00
    await approve(u, 2026, 10);
    const nov = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 11)).summary;
    const start = (await nov()).balanceStartMinutes;
    expect(start).toBe(-176 * 60);
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1800}' where id = $1`, [u]);
    expect((await nov()).balanceStartMinutes).toBe(start);
    expect((await nov()).balanceCorrectionMinutes ?? 0).toBe(0);
  });
});

describe('master data corrected after an approval', () => {
  const open = async (u: string, month: number) => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, month)).summary;
  const edit = async (u: string, patch: Record<string, unknown>) => {
    await b.as(admin);
    const { employment } = await b.user(u);
    expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id: u, employment: { ...employment, ...patch } } })).status).toBe(200);
  };

  it('a new opening balance reaches the next open month, with or without an earlier start date', async () => {
    for (const patch of [{}, { startDate: '2024-03-01' }]) {
      const u = await b.addUser('employee', 'Olaf Anfang', { startDate: '2026-10-01' });
      await approve(u, 2026, 10);
      const before = (await open(u, 11)).balanceStartMinutes;
      await edit(u, { openingBalanceMinutes: 600, ...patch });
      expect((await open(u, 11)).balanceStartMinutes).toBe(before + 600);
      expect((await open(u, 11)).balanceCorrectionMinutes).toBe(600);
    }
  });

  it('a start date entered later does not change the balance, a later opening balance does', async () => {
    const u = await b.addUser('employee', 'Olga Ohne', { startDate: undefined });
    await b.db.query(`update zt_users set created_at = '2026-10-01T08:00:00Z' where id = $1`, [u]);
    await approve(u, 2026, 10);
    const before = (await open(u, 11)).balanceStartMinutes;
    await edit(u, { startDate: '2019-01-07' });
    expect((await open(u, 11)).balanceStartMinutes).toBe(before);
    await approve(u, 2026, 11);
    await edit(u, { openingBalanceMinutes: 1200 });
    expect((await open(u, 12)).balanceCorrectionMinutes).toBe(1200);
  });
});

describe('people who left', () => {
  it('stay in every export of the months they have records in, and in no other', async () => {
    const boss = await b.addUser('manager', 'Lea Leitung');
    const u = await b.addUser('employee', 'Eva Ehemalig', { startDate: '2026-06-01' }, boss);
    const other = await b.addUser('employee', 'Fremd Ehemalig', { startDate: '2026-06-01' }, manager);
    await b.entry(u, '2026-06-03', '08:00', '12:00');
    await b.entry(u, '2026-07-01', '08:00', '12:00');
    await approve(u, 2026, 6);
    await approve(other, 2026, 6);
    const names = async (month: number, by = admin) => (await evaluateOrgMonth(b.db, await b.session(by), 2026, month)).employees.map((e) => e.user.name).filter((n) => n.includes('Ehemalig'));
    const before = await everyView(u, 2026, 6);
    await b.as(admin);
    for (const id of [u, other]) expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id, active: false } })).status).toBe(200);
    expect(await everyView(u, 2026, 6)).toEqual(before);
    expect(await names(6)).toEqual(['Eva Ehemalig', 'Fremd Ehemalig']);
    expect(await names(6, boss)).toEqual(['Eva Ehemalig']); // a manager sees the own team only
    expect(await names(7)).toEqual(['Eva Ehemalig']); // booked, not closed yet
    expect(await names(8)).toEqual([]);
    // with an end date on record the last month is complete even without bookings
    await b.db.query(`update zt_users set employment = employment || '{"endDate":"2026-08-14"}' where id = $1`, [u]);
    expect(await names(8)).toEqual(['Eva Ehemalig']);
    expect(await names(9)).toEqual([]);
  });
});

describe('people who do payroll now', () => {
  it('stay in the exports of the months before, and only there', async () => {
    const u = await b.addUser('employee', 'Wera Wechsel', { startDate: '2026-06-01' });
    const sick = await b.addUser('employee', 'Klara Wechsel', { startDate: '2026-06-01' });
    await b.entry(u, '2026-06-03', '08:00', '12:00');
    await b.entry(u, '2026-07-01', '08:00', '12:00');
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-07-01','2026-07-31','sick','approved')`, [b.orgId, sick]);
    await approve(u, 2026, 6);
    const names = async (month: number) => (await evaluateOrgMonth(b.db, await b.session(admin), 2026, month)).employees.map((e) => e.user.name).filter((n) => n.includes('Wechsel'));
    const before = await everyView(u, 2026, 6);
    // a month that is only open says nothing about somebody
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,9,'open')`, [b.orgId, u]);
    await b.db.query(`update zt_users set role = 'payroll' where id = any($1::uuid[])`, [[u, sick]]);
    expect(await everyView(u, 2026, 6)).toEqual(before);
    expect(await names(6)).toEqual(['Wera Wechsel']);
    expect(await names(7)).toEqual(['Klara Wechsel', 'Wera Wechsel']);
    for (const month of [8, 9]) expect(await names(month)).toEqual([]);
  });
});

describe('who confirmed the month', () => {
  const pdfOf = async (userId: string, month: number, all = false) => {
    await b.as(admin);
    const r = await b.call(journal.GET, { url: `/api/export/journal?year=2026&month=${month}${all ? '&all=1' : `&userId=${userId}`}` });
    return pdfText(new Uint8Array(await r.res.arrayBuffer()));
  };
  const apiOf = async (userId: string) => {
    const api = await b.call(v1.GET, { url: '/api/v1/payroll/2026/10', params: { path: ['payroll', '2026', '10'] }, headers: { authorization: `Bearer ${apiKey}` } });
    return api.body.data.find((x: { userId: string }) => x.userId === userId);
  };

  it('direct approval: no employee confirmation is claimed', async () => {
    const u = await b.addUser('employee', 'Dora Direkt', { startDate: '2026-10-01' });
    const row = await approve(u, 2026, 10);
    expect(row.submitted_at).toBeNull();
    const pdf = await pdfOf(u, 10);
    expect(pdf).not.toContain('Elektronisch bestätigt');
    expect(pdf).toContain('Freigabe durch Arbeitgeber ohne Bestätigung der Arbeitnehmer:in');
    expect(pdf).toMatch(/Eingereicht\n–\n/);
    expect(pdf).toContain('Inge Chefin');
    const a = await apiOf(u);
    expect(a.submittedAt).toBeNull();
    expect(a.submittedBy).toBeNull();
  });

  it('submitted by the employee: confirmed by name', async () => {
    const u = await b.addUser('employee', 'Emil Eigen', { startDate: '2026-10-01' });
    await b.as(u);
    expect((await period({ action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' })).status).toBe(200);
    expect(await pdfOf(u, 10)).toContain('Elektronisch bestätigt durch Emil Eigen');
    await approve(u, 2026, 10);
    const pdf = await pdfOf(u, 10);
    expect(pdf).toContain('Elektronisch bestätigt durch Emil Eigen');
    expect(pdf).toContain('freigegeben am');
    expect(pdf).not.toContain('ohne Bestätigung');
    expect((await apiOf(u)).submittedBy).toBe('employee');
  });

  it('submitted by the manager: named as such in PDF, XLSX and API', async () => {
    const u = await b.addUser('employee', 'Sara Stellvertreten', { startDate: '2026-10-01' }, manager);
    await b.as(manager);
    expect((await period({ action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht', userId: u })).status).toBe(200);
    await approve(u, 2026, 10);
    const pdf = await pdfOf(u, 10);
    expect(pdf).not.toContain('Elektronisch bestätigt');
    expect(pdf).toContain('ohne Bestätigung der Arbeitnehmer:in');
    expect(pdf).toContain('durch Nina Leitung');
    expect((await apiOf(u)).submittedBy).toBe('employer');
    const view = await everyView(u, 2026, 10);
    expect(JSON.stringify(view.xlsx.Lohnverrechnung)).toContain('durch Nina Leitung');
  });

  it('corrected between confirmation and approval: the PDF says so', async () => {
    const u = await b.addUser('employee', 'Karl Korrigiert', { startDate: '2026-10-01' }, manager);
    await b.entry(u, '2026-10-01', '08:00', '12:00');
    await b.as(u);
    await period({ action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' });
    await b.as(manager);
    expect((await b.call(entries.POST, { body: { userId: u, date: '2026-10-02', start: '08:00', end: '12:00', breakMinutes: 0 } })).status).toBe(201);
    await approve(u, 2026, 10);
    expect(await pdfOf(u, 10)).toContain('Nach der Bestätigung geändert');
  });

  it('reopening removes the old approval and the old confirmation', async () => {
    const u = await b.addUser('employee', 'Otto Offen', { startDate: '2026-10-01' });
    await b.as(u);
    await period({ action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' });
    await approve(u, 2026, 10);
    await b.as(admin);
    const re = await period({ action: 'reopen', year: 2026, month: 10, userId: u, reason: 'Korrektur' });
    expect(re.body.period).toMatchObject({ status: 'reopened', approved_at: null, approved_by: null, submitted_at: null, submitted_by: null, exported_at: null });
    expect((await b.db.query(`select snapshot from zt_periods where user_id = $1`, [u])).rows[0].snapshot).toBeNull();
    await b.as(u);
    await period({ action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' });
    const pdf = await pdfOf(u, 10);
    expect(pdf).toMatch(/Freigegeben\n–\n/);
    expect(pdf).not.toContain('freigegeben am');
    expect((await apiOf(u)).approvedAt).toBeNull();
    // the earlier approval stays in the audit log
    const log = await b.db.query<{ before: { approved_at: string } }>(`select before from zt_audit_log where action = 'period.reopen' and entity_id = $1`, [re.body.period.id]);
    expect(log.rows[0].before.approved_at).toBeTruthy();
  });

  it('the collective PDF names the approver as well', async () => {
    const u = await b.addUser('employee', 'Gerda Gesamt', { startDate: '2026-08-01' });
    await approve(u, 2026, 8);
    expect(await pdfOf(u, 8, true)).toContain('Inge Chefin');
  });
});

describe('absences of an approved month', () => {
  it('create, decide and delete are refused for every month they touch', async () => {
    const u = await b.addUser('employee', 'Anna Abwesend', { startDate: '2026-09-01' }, manager);
    const add = async (by: string, body: Record<string, unknown>) => {
      await b.as(by);
      return b.call(absences.POST, { body });
    };
    const taken = (await add(manager, { userId: u, dateFrom: '2026-10-19', dateTo: '2026-10-20', type: 'vacation' })).body.absence.id;
    const spanning = (await add(manager, { userId: u, dateFrom: '2026-09-29', dateTo: '2026-10-02', type: 'vacation' })).body.absence.id;
    await approve(u, 2026, 10);
    const before = await everyView(u, 2026, 10);

    for (const [by, extra] of [[u, {}], [manager, { userId: u }], [admin, { userId: u }]] as const) {
      const sick = await add(by, { dateFrom: '2026-10-12', dateTo: '2026-10-14', type: 'sick', ...extra });
      expect(sick.status).toBe(409);
      expect(sick.body.error).toContain('Oktober 2026');
      // only the last day, or a whole month in between, lies in October
      expect((await add(by, { dateFrom: '2026-09-28', dateTo: '2026-10-01', type: 'sick', ...extra })).status).toBe(409);
      expect((await add(by, { dateFrom: '2026-09-28', dateTo: '2026-11-03', type: 'sick', ...extra })).status).toBe(409);
    }
    for (const by of [manager, admin]) {
      await b.as(by);
      for (const status of ['approved', 'rejected']) expect((await b.call(absenceById.PATCH, { method: 'PATCH', params: { id: taken }, body: { status, reason: 'x' } })).status).toBe(409);
      for (const id of [taken, spanning]) expect((await b.call(absenceById.DELETE, { method: 'DELETE', params: { id } })).status).toBe(409);
    }
    expect(await everyView(u, 2026, 10)).toEqual(before);
    // the open months still accept absences
    expect((await add(u, { dateFrom: '2026-11-04', dateTo: '2026-11-04', type: 'sick' })).status).toBe(201);
  });

  it('a submitted month is closed for the employee and open for the manager', async () => {
    const u = await b.addUser('employee', 'Sub Mittiert', { startDate: '2026-10-01' }, manager);
    await b.as(u);
    await period({ action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' });
    const mine = await b.call(absences.POST, { body: { dateFrom: '2026-10-05', dateTo: '2026-10-05', type: 'sick' } });
    expect(mine.status).toBe(409);
    expect(mine.body.error).toContain('eingereicht');
    await b.as(manager);
    expect((await b.call(absences.POST, { body: { userId: u, dateFrom: '2026-10-05', dateTo: '2026-10-05', type: 'sick' } })).status).toBe(201);
  });
});
