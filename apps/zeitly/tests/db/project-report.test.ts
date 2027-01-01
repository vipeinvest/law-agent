import ExcelJS from 'exceljs';
import { extractText, getDocumentProxy } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as projects from '@/app/api/admin/projects/route';
import * as assign from '@/app/api/admin/projects/assign/route';
import * as entries from '@/app/api/entries/route';
import * as entry from '@/app/api/entries/[id]/route';
import * as file from '@/app/api/export/project/route';
import * as periods from '@/app/api/periods/route';
import { amountOf, NO_PROJECT, ownNote, projectLabor, projectReport, projectsFor, projectTotals, readReport, reportQuery } from '@/lib/project-report';
import { listProjects } from '@/lib/repo';

let b: Bench;
let owner: string, manager: string, anna: string, bert: string;
let roof: string, yard: string, foreign: string, foreignEntry: string;

const book = async (as: string, body: object): Promise<string> => {
  await b.as(as);
  const r = await b.call(entries.POST, { body: { breakMinutes: 0, ...body } });
  expect(r.status).toBe(201);
  return r.body.entry.id;
};
const project = async (body: object) => b.call(projects.POST, { body });
const report = async (id: string | null, from = '2026-09-01', to = '2026-09-30', travel = true) => projectReport(b.db, await b.org(), id, from, to, travel);
const download = async (q: string) => {
  const res = (await (file.GET as unknown as (r: Request, c: object) => Promise<Response>)(new Request(`http://localhost/api/export/project?${q}`), { params: {} })) as Response;
  return { status: res.status, name: res.headers.get('content-disposition'), data: new Uint8Array(await res.arrayBuffer()) };
};
const pdfText = async (data: Uint8Array) => (await extractText(await getDocumentProxy(data), { mergePages: true })).text;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-05T09:00:00Z') });
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Chef');
  manager = await b.addUser('manager', 'Mona Leitung');
  anna = await b.addUser('employee', 'Anna Dach', { startDate: '2026-01-01', trackingStart: '2026-09-01' }, manager);
  bert = await b.addUser('employee', 'Bert Hof', { startDate: '2026-01-01', trackingStart: '2026-09-01' }, manager);
  await b.as(owner);
  roof = (await project({ code: 'dach', name: 'Dachausbau', customer: 'Familie Muster', billable: true, rate: 85.5 })).body.project.id;
  yard = (await project({ code: 'HOF', name: 'Hofpflege' })).body.project.id;
  await book(anna, { date: '2026-09-07', start: '08:00', end: '12:20', projectId: roof, note: 'Sparren gesetzt' });
  await book(anna, { date: '2026-09-07', start: '07:30', end: '08:00', type: 'travel', projectId: roof });
  await book(bert, { date: '2026-09-08', durationMinutes: 90, projectId: roof, note: 'Material' });
  await book(bert, { date: '2026-09-09', start: '20:00', end: '22:00', type: 'oncall', projectId: roof });
  await book(bert, { date: '2026-10-01', start: '08:00', end: '09:00', projectId: roof });
  const org = (await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('andere', 'Andere GmbH') returning id`)).rows[0].id;
  const other = (await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name) values ($1, 'x@andere.at', 'Xaver Anders') returning id`, [org])).rows[0].id;
  foreign = (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name) values ($1, 'X', 'Fremd') returning id`, [org])).rows[0].id;
  foreignEntry = (await b.db.query<{ id: string }>(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, project_id) values ($1,$2,'2026-09-07',60,$3) returning id`, [org, other, foreign])).rows[0].id;
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

describe('hours of a project', () => {
  it('lists work and travel of the span with who did what, without standby', async () => {
    const r = await report(roof);
    expect(r.lines.map((l) => [l.date, l.name, l.type, l.minutes, l.note, l.locked])).toEqual([
      ['2026-09-07', 'Anna Dach', 'travel', 30, null, false],
      ['2026-09-07', 'Anna Dach', 'work', 260, 'Sparren gesetzt', false],
      ['2026-09-08', 'Bert Hof', 'work', 90, 'Material', false],
    ]);
    expect(r).toMatchObject({ work: 350, travel: 30, running: 0, people: [{ name: 'Anna Dach', minutes: 290 }, { name: 'Bert Hof', minutes: 90 }] });
    expect(r.open.map((o) => `${o.name} ${o.month}`)).toEqual(['Anna Dach 9', 'Bert Hof 9']);
    expect(await report(roof, '2026-09-01', '2026-09-30', false)).toMatchObject({ work: 350, travel: 0, people: [{ minutes: 260 }, { minutes: 90 }] });
    expect(await projectTotals(b.db, await b.org(), '2026-09-01', '2026-09-30')).toEqual({ [roof]: { minutes: 380, cost: 0, unrated: 380 } });
  });

  it('costs what its people cost an hour, as far as that is known, and customers never read it', async () => {
    const cost = (id: string, rate: number | null) => b.db.query(`update zt_users set employment = employment || jsonb_build_object('hourlyCost', $2::numeric) where id = $1`, [id, rate]);
    const labor = async () => projectLabor(b.db, b.orgId, (await report(roof)).lines);
    expect(await labor()).toEqual({ cost: 0, unrated: 380, without: [{ id: anna, name: 'Anna Dach' }, { id: bert, name: 'Bert Hof' }] });
    await cost(anna, 24);
    expect(await labor()).toEqual({ cost: 115.92, unrated: 90, without: [{ id: bert, name: 'Bert Hof' }] }); // 4,83 h
    await cost(bert, 30);
    expect(await labor()).toEqual({ cost: 160.92, unrated: 0, without: [] });
    expect((await projectTotals(b.db, await b.org(), '2026-09-01', '2026-09-30'))[roof]).toEqual({ minutes: 380, cost: 160.92, unrated: 0 });
    expect(JSON.stringify(await report(roof))).not.toMatch(/\b160\b/);
    await cost(anna, null);
    await cost(bert, null);
  });

  it('counts a clock that is still running only in a span with its day', async () => {
    await b.db.query(`insert into zt_timers (user_id, org_id, started_at, project_id) values ($1,$2,'2026-10-05T06:00:00Z',$3)`, [anna, b.orgId, roof]);
    expect((await report(roof)).running).toBe(0);
    expect((await report(roof, '2026-10-01', '2026-10-31')).running).toBe(1);
    await b.db.query(`delete from zt_timers`);
  });

  it('takes the amount from the hours as they are printed', () => {
    expect(amountOf(380, 85.5)).toBe(541.22); // 6,33 h × 85,50 €
    expect(amountOf(0, 85.5)).toBe(0);
    expect(amountOf(21, 85.5)).toBe(29.93); // 29,925 €
  });

  it('keeps the rate from everybody but admins', async () => {
    expect((await listProjects(b.db, b.orgId, false))[0]).not.toHaveProperty('hourly_rate');
    await b.as(owner);
    expect((await project({ code: 'Y', name: 'Y', rate: -1 })).status).toBe(400);
  });
});

describe('the file for the customer', () => {
  const q = (more = {}) => `id=${roof}&${reportQuery('2026-09-01', '2026-09-30', { names: true, notes: true, times: true, travel: true, amounts: true, ...more })}`;

  it('shows what was chosen', async () => {
    await b.as(owner);
    const full = await download(q());
    expect([full.status, full.name]).toEqual([200, 'attachment; filename="Stundennachweis_DACH_2026-09-01_2026-09-30.pdf"']);
    const text = await pdfText(full.data);
    for (const s of ['Stundennachweis', 'Familie Muster', 'Dachausbau', 'Anna Dach', 'Sparren gesetzt', '08:00–12:20', 'Reisezeit', '6:20 h', '541,22 €', 'netto', 'Unterschrift Kunde']) expect(text).toContain(s);
    const bare = await pdfText((await download(q({ names: false, notes: false, times: false, travel: false, amounts: false }))).data);
    for (const s of ['Anna', 'Bert', 'Sparren', '08:00', 'Reisezeit', '€']) expect(bare).not.toContain(s);
    expect(bare).toContain('5:50 h');
  });

  it('has its own rates for helpers and travel, each with its hours', async () => {
    await b.as(owner);
    const change = (more: object) => project({ id: roof, code: 'DACH', name: 'Dachausbau', customer: 'Familie Muster', billable: true, rate: 85.5, ...more });
    const helper = (on: boolean) => b.db.query(`update zt_users set employment = employment || jsonb_build_object('helper', $2::boolean) where id = $1`, [bert, on]);
    const sums = async (more = {}) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load((await download(`${q({ names: false, ...more })}&format=xlsx`)).data.buffer as ArrayBuffer);
      return (wb.getWorksheet('Summen')!.getSheetValues().slice(2) as unknown[][]).map((r) => r.slice(1));
    };
    try {
      await helper(true);
      expect((await sums()).at(-1)).toEqual(['Gesamt zu 85,50 €', '6:20', 6.33, 541.22]); // the project has no rate for helpers
      expect((await change({ helperRate: 52, travelRate: 40 })).status).toBe(200);
      const all = [['Arbeit zu 85,50 €', '4:20', 4.33, 370.22], ['Lehrlinge und Hilfskräfte zu 52,00 €', '1:30', 1.5, 78], ['Reisezeit zu 40,00 €', '0:30', 0.5, 20]];
      expect((await sums()).slice(-4)).toEqual([...all, ['Gesamt', '6:20', 380 / 60, 468.22]]);
      const text = await pdfText((await download(q())).data);
      for (const t of ['4,33 h × 85,50 €', '1,5 h × 52,00 €', '0,5 h × 40,00 €', '468,22 €']) expect(text).toContain(t);
      // somebody who saves the project without these fields leaves them as they are
      const saved = (await change({ customer: 'Familie Muster' })).body.project;
      expect([saved.helper_rate, saved.travel_rate].map(Number)).toEqual([52, 40]);
      // many hours fit beside their amount
      await b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, type, location, project_id, source) select $1, $2, d::date, 600, 'work', 'field', $3, 'manual' from generate_series('2026-09-16'::date, '2026-09-27', '1 day') d`, [b.orgId, bert, roof]);
      expect(await pdfText((await download(q())).data)).toContain('Lehrlinge und Hilfskräfte: 121,5 h × 52,00 €');
      await b.db.query(`delete from zt_time_entries where user_id = $1 and duration_minutes = 600`, [bert]);
      const projectsNow = (await projectsFor(b.db, await b.session(owner))).projects;
      expect((await projectTotals(b.db, await b.org(), '2026-09-01', '2026-09-30', undefined, projectsNow))[roof].billed).toBe(468.22);
      await change({ helperRate: null, travelRate: 0 });
      expect((await sums()).at(-1)![3]).toBe(498.47); // 5,83 h × 85,50 €, the way is free
      await b.as(manager);
      expect((await projectsFor(b.db, await b.session(manager))).projects.find((p) => p.id === roof)).toMatchObject({ rate: null, helperRate: null, travelRate: null });
      expect((await listProjects(b.db, b.orgId, false))[0]).not.toHaveProperty('travel_rate');
      await b.as(owner);
      expect((await change({ travelRate: -1 })).status).toBe(400);
    } finally {
      await helper(false);
      await b.as(owner);
      await change({ helperRate: null, travelRate: null });
    }
  });

  it('names the break where it shows the times', async () => {
    const id = await book(anna, { date: '2026-09-10', start: '08:00', end: '16:30', breakMinutes: 30, projectId: yard });
    await b.as(owner);
    const of = (more = {}) => q(more).replace(roof, yard);
    expect(await pdfText((await download(of())).data)).toMatch(/08:00–16:30[^]*Pause 0:30/);
    expect(await pdfText((await download(of({ times: false }))).data)).not.toContain('Pause');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await download(`${of()}&format=xlsx`)).data.buffer as ArrayBuffer);
    const rows = wb.getWorksheet('Stundennachweis')!.getSheetValues().slice(1) as unknown[][];
    expect([rows[0][4], rows[1][4]]).toEqual(['Pause', '0:30']);
    await b.db.query(`delete from zt_time_entries where id = $1`, [id]);
  });

  it('comes as a workbook with figures', async () => {
    await b.as(owner);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await download(`${q({ names: false })}&format=xlsx`)).data.buffer as ArrayBuffer);
    const rows = wb.getWorksheet('Stundennachweis')!.getSheetValues().slice(1) as unknown[][];
    expect(rows[0].slice(1)).toEqual(['Datum', 'Von', 'Bis', 'Art', 'Leistung', 'h:mm', 'Stunden']);
    expect(rows[2].slice(1)).toEqual(['7.9.2026', '08:00', '12:20', 'Arbeit', 'Sparren gesetzt', '4:20', 260 / 60]);
    // the rows add up to the total
    expect(rows.slice(1).reduce((sum, r) => sum + (r.at(-1) as number), 0)).toBeCloseTo(380 / 60);
    expect(wb.getWorksheet('Summen')!.lastRow!.values).toEqual([undefined, 'Gesamt zu 85,50 €', '6:20', 6.33, 541.22]);
    expect(JSON.stringify(wb.model)).not.toContain('Anna');
  });

  it('is written to the log and refused without hours, for others and for another company', async () => {
    await b.as(owner);
    const { rows } = await b.db.query<{ entity_id: string }>(`select entity_id from zt_audit_log where action = 'export.project'`);
    expect(rows[0].entity_id).toBe(roof);
    expect((await download(`id=${yard}&von=2026-09-01&bis=2026-09-30`)).status).toBe(404);
    expect((await download(`id=${foreign}&von=2026-09-01&bis=2026-09-30`)).status).toBe(404);
    expect((await download('id=kein-uuid')).status).toBe(404);
  });
});

describe('putting bookings on a project', () => {
  const put = (projectId: string | null, ...entryIds: string[]) => b.call(assign.POST, { body: { projectId, entryIds } });

  it('changes nothing but the project and leaves closed months alone', async () => {
    const [free, closed] = [await book(anna, { date: '2026-10-02', start: '08:00', end: '16:30', breakMinutes: 30, note: 'Hecke' }), await book(bert, { date: '2026-09-10', durationMinutes: 60 })];
    await b.as(owner);
    expect((await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: bert, year: 2026, month: 9 } })).status).toBe(200);
    expect((await report(null)).lines).toMatchObject([{ id: closed, locked: true }]);
    expect((await put(yard, free, closed)).body).toEqual({ changed: 1, kept: 1 });
    expect((await report(yard, '2026-10-01', '2026-10-31')).lines).toMatchObject([{ id: free, minutes: 480, note: 'Hecke' }]);
    expect((await report(null, '2026-10-01', '2026-10-31')).lines).toEqual([]);
    expect((await put(null, free)).body).toEqual({ changed: 1, kept: 0 });
    expect((await report(roof)).open.map((o) => o.name)).toEqual(['Anna Dach']);
  });

  it('keeps the times, breaks and origin of each booking, also on the night the clocks go back', async () => {
    const row = async (id: string) => (await b.db.query<Record<string, unknown>>(`select start_at, end_at, break_minutes, breaks, source, note, updated_at = created_at as untouched from zt_time_entries where id = $1`, [id])).rows[0];
    const insert = async (source: string, start: string, end: string, by: string | null = anna) => (await b.db.query<{ id: string }>(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, source, created_by, created_at, updated_at) values ($1,$2,($3::timestamptz at time zone 'Europe/Vienna')::date,$3,$4,$5,$6,'2026-10-01','2026-10-01') returning id`, [b.orgId, anna, start, end, source, by])).rows[0].id;
    // 02:50 in summer to 02:10 in winter time
    const [night, plan] = [await insert('timer', '2026-10-25T00:50:00Z', '2026-10-25T01:10:00Z'), await insert('plan', '2026-10-26T07:00:00Z', '2026-10-26T15:00:00Z', null)];
    const before = [await row(night), await row(plan)];
    await b.as(owner);
    expect((await put(yard, night, plan)).body).toEqual({ changed: 2, kept: 0 });
    expect((await put(yard, night)).body).toEqual({ changed: 0, kept: 0 });
    expect([await row(night), await row(plan)]).toEqual([{ ...before[0], untouched: false }, before[1]]);
    expect((await report(yard, '2026-10-25', '2026-10-25')).work).toBe(20);
    // the same for a correction that leaves day and times as they are
    expect((await b.call(entry.PATCH, { params: { id: night }, body: { date: '2026-10-25', start: '02:50', end: '02:10', note: 'Alarm' } })).status).toBe(200);
    expect(await row(night)).toMatchObject({ start_at: before[0].start_at, end_at: before[0].end_at, note: 'Alarm' });
    await b.db.query(`delete from zt_time_entries where id = any($1::uuid[])`, [[night, plan]]);
  });

  it('leaves months alone that were handed in', async () => {
    const id = await book(anna, { date: '2026-08-03', durationMinutes: 60 });
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,8,'submitted')`, [b.orgId, anna]);
    await b.as(owner);
    expect((await put(yard, id)).body).toEqual({ changed: 0, kept: 1 });
    await b.db.query(`delete from zt_periods where year = 2026 and month = 8`);
    await b.db.query(`delete from zt_time_entries where id = $1`, [id]);
  });

  it('is for admins and stays within the company', async () => {
    const id = (await report(roof)).lines[0].id;
    await b.as(owner);
    expect((await put(foreign, id)).status).toBe(400);
    expect((await put(yard, foreignEntry)).body).toEqual({ changed: 0, kept: 1 });
    await b.as(manager);
    expect((await put(yard, id)).status).toBe(401);
    expect((await report(roof)).lines.map((l) => l.id)).toContain(id);
  });
});

it('an approved month counts as it was approved, whatever the rounding is today', async () => {
  const carl = await b.addUser('employee', 'Carl Alt', { startDate: '2026-01-01', trackingStart: '2026-09-01' }, manager);
  await b.db.query(`update zt_orgs set settings = settings || '{"roundingMinutes": 15}' where id = $1`, [b.orgId]);
  for (const day of ['14', '15', '16']) await book(carl, { date: `2026-09-${day}`, start: '08:00', end: '12:08', projectId: yard });
  await b.as(owner);
  expect((await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: carl, year: 2026, month: 9 } })).status).toBe(200);
  await b.db.query(`update zt_orgs set settings = settings - 'roundingMinutes' where id = $1`, [b.orgId]);
  expect((await report(yard)).work).toBe(3 * 255);
  expect((await projectTotals(b.db, await b.org(), '2026-09-01', '2026-09-30'))[yard].minutes).toBe(3 * 255);
  // and with the rules it is reopened with
  expect((await b.call(periods.POST, { body: { action: 'reopen', userId: carl, year: 2026, month: 9, reason: 'Nachtrag' } })).status).toBe(200);
  expect((await report(yard)).work).toBe(3 * 255);
});

it('customers read what people wrote, not what the app added', () => {
  expect(['Gaube · Ende eingetragen von Mona Leitung: krank heimgegangen', 'Ende eingetragen von Mona Leitung: vergessen', 'wie geplant', 'wie geplant (automatisch)', 'Plan (automatisch): Messe', 'Plan: Messe', ' Plan zeichnen ', null].map(ownNote)).toEqual(['Gaube', '', '', '', 'Messe', 'Messe', 'Plan zeichnen', '']);
});

it('reads span and choices from the address', () => {
  expect(readReport({}, '2026-10-05')).toMatchObject({ from: '2026-09-01', to: '2026-09-30', view: { names: false, notes: true, times: false } });
  expect(readReport({}, '2026-10-20')).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
  expect(readReport({ von: '2026-09-30', bis: '2026-09-01', f: '1', zeiten: '1' }, '2026-10-05')).toEqual({ from: '2026-09-01', to: '2026-09-30', view: { names: false, notes: false, times: true, travel: false, amounts: false } });
  expect(readReport({ von: '2026-02-31', bis: '2026-03-31' }, '2026-10-20').from).toBe('2026-10-01');
  expect(readReport({ von: '2020-01-01', bis: '2026-01-01' }, '2026-10-20').to).toBe('2021-02-04');
  expect(NO_PROJECT).toBe('ohne');
});

describe('whoever leads a team', () => {
  it('sees and downloads the hours of the own people, without rates', async () => {
    const olga = await book(owner, { date: '2026-09-21', durationMinutes: 45, projectId: roof, note: 'Besprechung mit dem Kunden' });
    await b.as(manager);
    const mine = new Set([manager, anna, bert]);
    const all = await report(roof);
    const own = await projectReport(b.db, await b.org(), roof, '2026-09-01', '2026-09-30', true, mine);
    expect(own.lines.length).toBeGreaterThan(0);
    expect([own.others, all.others]).toEqual([true, false]);
    expect(all.work - own.work).toBe(all.lines.filter((l) => !mine.has(l.userId)).reduce((n, l) => n + l.minutes, 0));
    expect(own.open.map((o) => o.name)).not.toContain('Olga Chef');
    const pdf = await download(`id=${roof}&von=2026-09-01&bis=2026-09-30&f=1&namen=1&notizen=1&betrag=1`);
    expect(pdf.status).toBe(200);
    const text = await pdfText(pdf.data);
    expect(text).toContain('Anna Dach');
    for (const hidden of ['Besprechung', 'Olga', '85,50', '€']) expect(text, hidden).not.toContain(hidden);
    expect(text).toContain('Stunden eines Teams, auf dem Projekt gibt es noch weitere');
    const totals = await projectTotals(b.db, await b.org(), '2026-09-01', '2026-09-30', mine);
    expect(totals[roof].minutes).toBe(own.work + own.travel);
    await b.db.query(`delete from zt_time_entries where id = $1`, [olga]);
  });
  it('changes no project, and employees and payroll get nothing', async () => {
    await b.as(manager);
    expect((await project({ code: 'NEU', name: 'Neu' })).status).toBeGreaterThanOrEqual(401);
    for (const role of ['employee', 'payroll'] as const) {
      await b.as(await b.addUser(role, `Nur ${role === 'payroll' ? 'Lohn' : 'Team'}`));
      expect((await download(`id=${roof}&von=2026-09-01&bis=2026-09-30`)).status, role).toBe(401);
    }
  });
});
