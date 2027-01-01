import ExcelJS from 'exceljs';
import { extractText, getDocumentProxy } from 'unpdf';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as projects from '@/app/api/admin/projects/route';
import * as list from '@/app/api/admin/projects/import/route';
import * as file from '@/app/api/export/project/route';
import { billOf, costlyProjects, projectsFor, projectTotals, reportQuery } from '@/lib/project-report';
import { listProjects } from '@/lib/repo';

/** Objects of a cleaning company: a price a month, and the hours it was worked out with. */
let b: Bench;
let owner: string, lead: string, ayse: string, office: string;
const save = (body: object) => b.call(projects.POST, { body });
const read = async (text: string, dryRun = true) => b.call(list.POST, { body: { text, dryRun } });
const SEPTEMBER = ['2026-09-01', '2026-09-30'] as const;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-05T09:00:00Z') });
  b = await createBench();
  owner = await b.addUser('owner', 'Dragana Chefin');
  lead = await b.addUser('manager', 'Marija Leitung');
  ayse = await b.addUser('employee', 'Ayse Frueh', { startDate: '2026-01-01', hourlyCost: 20 }, lead);
  await b.as(owner);
  office = (await save({ code: 'KANZLEI', name: 'Kanzlei Huber', customer: 'Huber KG', billable: true, monthlyPrice: 980, plannedMinutes: 2400 })).body.project.id;
  for (const [day, minutes] of [['2026-09-07', 1200], ['2026-09-14', 1380], ['2026-10-01', 240]] as const)
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, project_id, source, created_by) values ($1,$2,$3,$4,$5,'manual',$2)`, [b.orgId, ayse, day, minutes, office]);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

it('a price for the month is billed for whole months only, however many hours it took', async () => {
  const p = (await projectsFor(b.db, await b.session(owner))).projects[0];
  expect(p).toMatchObject({ rate: null, monthlyPrice: 980, plannedMinutes: 2400 });
  const lines = [{ type: 'work' as const, minutes: 2580, helper: false }];
  expect(billOf(p, lines, ...SEPTEMBER)).toEqual({ parts: [{ label: 'Pauschale', minutes: 2580, rate: 980, amount: 980, months: 1 }], amount: 980 });
  expect(billOf(p, lines, '2026-12-01', '2027-02-28')).toMatchObject({ amount: 2940, parts: [{ months: 3 }] });
  for (const [from, to] of [['2026-09-02', '2026-09-30'], ['2026-09-01', '2026-09-29'], ['2026-09-15', '2026-10-14']]) expect(billOf(p, lines, from, to), from).toBeNull();
  const totals = await projectTotals(b.db, await b.org(), ...SEPTEMBER, undefined, [p]);
  expect(totals[office]).toEqual({ minutes: 2580, cost: 860, unrated: 0, billed: 980 });
});

it('names the projects that took more hours than worked out, or cost more than they bring', () => {
  const p = (id: string, more: object) => ({ id, name: id, rate: null, helperRate: null, travelRate: null, monthlyPrice: null, plannedMinutes: null, active: true, ...more }) as never;
  const all = [p('fits', { plannedMinutes: 600 }), p('longer', { plannedMinutes: 600 }), p('loss', { monthlyPrice: 100 }), p('both', { plannedMinutes: 300, monthlyPrice: 100 }), p('unrated', { monthlyPrice: 10 }), p('quiet', { plannedMinutes: 60 })];
  const t = (minutes: number, cost = 0, billed: number | null = null, unrated = 0) => ({ minutes, cost, unrated, billed });
  expect(costlyProjects(all, { fits: t(600), longer: t(645), loss: t(600, 180.5, 100), both: t(360, 120, 100), unrated: t(600, 50, 10, 60) })).toEqual([
    { id: 'loss', name: 'loss', beyond: 0, loss: 80.5 },
    { id: 'unrated', name: 'unrated', beyond: 0, loss: 40 }, // at least that much
    { id: 'both', name: 'both', beyond: 60, loss: 20 },
    { id: 'longer', name: 'longer', beyond: 45, loss: 0 },
  ]);
});

it('either by the hour or by the month, and what was left out stays', async () => {
  await b.as(owner);
  const base = { id: office, code: 'KANZLEI', name: 'Kanzlei Huber', customer: 'Huber KG', billable: true };
  expect(await save({ ...base, rate: 30, monthlyPrice: 980 })).toMatchObject({ status: 400, body: { error: 'Bitte entweder einen Stundensatz oder eine Pauschale pro Monat eintragen.' } });
  // a page from before does not know the price of the month
  expect(await save({ ...base, rate: 30 })).toMatchObject({ status: 400 });
  expect((await save(base)).body.project).toMatchObject({ planned_minutes: 2400 });
  expect((await projectsFor(b.db, await b.session(owner))).projects[0]).toMatchObject({ monthlyPrice: 980, plannedMinutes: 2400 });
  for (const wrong of [{ monthlyPrice: -1 }, { plannedMinutes: -60 }, { plannedMinutes: 0.5 }]) expect((await save({ ...base, ...wrong })).status).toBe(400);
});

it('who leads a team sees the hours planned, and nobody but admins the price', async () => {
  expect((await projectsFor(b.db, await b.session(lead))).projects[0]).toMatchObject({ monthlyPrice: null, plannedMinutes: 2400 });
  const open = (await listProjects(b.db, b.orgId, false))[0];
  expect(open).not.toHaveProperty('monthly_price');
  expect(open).not.toHaveProperty('planned_minutes');
});

it('the customer reads the price of the month and not the hours it was worked out with', async () => {
  await b.as(owner);
  const get = async (from: string, to: string, format = '') => {
    const q = `id=${office}&${reportQuery(from, to, { names: false, notes: true, times: false, travel: true, amounts: true })}${format}`;
    return new Uint8Array(await (await (file.GET as unknown as (r: Request, c: object) => Promise<Response>)(new Request(`http://localhost/api/export/project?${q}`), { params: {} })).arrayBuffer());
  };
  const text = async (from: string, to: string) => (await extractText(await getDocumentProxy(await get(from, to)), { mergePages: true })).text;
  const month = await text(...SEPTEMBER);
  for (const t of ['43:00 h', 'Pauschale, netto', '980,00 €']) expect(month).toContain(t);
  expect(month).not.toContain('40:00');
  expect(await text('2026-09-01', '2026-10-31')).toContain('Pauschale für 2 Monate, netto');
  expect(await text('2026-09-01', '2026-09-15')).not.toContain('€');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await get(...SEPTEMBER, '&format=xlsx')).buffer as ArrayBuffer);
  expect((wb.getWorksheet('Summen')!.getSheetValues().slice(2) as unknown[][]).map((r) => r.slice(1))).toEqual([['Gesamt, Pauschale', '43:00', 43, 980]]);
});

it('reads a list of objects from Excel, shows it first and creates what is new', async () => {
  await b.as(owner);
  const text = [
    'Objekt-Nr.\tObjekt\tKunde\tStunden/Monat\tPauschale/Monat\tStundensatz',
    '101\tOrdination Dr. Moser\tDr. Moser\t22,5\t640,00\t',
    '102\tStiegenhaus Lindengasse 4\tHV Berger\t8\t€ 1.240,50\t',
    '\tGlasreinigung Autohaus\tAutohaus Pichler\t\t\t38,50',
    'KANZLEI\tKanzlei Huber\tHuber KG\t40\t980\t',
    '104\tLager\tSpedition\tviel\t\t',
    '105\tHalle\tSpedition\t10\t500\t30',
    '102\tNoch eines\t\t\t\t',
    '106\t\tOhne Namen\t\t\t',
    '',
  ].join('\n');
  const before = await b.db.query(`select 1 from zt_projects`);
  const preview = await read(text);
  expect(preview.status).toBe(200);
  expect(preview.body.rows.map((r: { code: string; state: string; message?: string }) => [r.code, r.state, r.message ?? null])).toEqual([
    ['101', 'new', null],
    ['102', 'new', null],
    ['GLASREINIGUNG', 'new', null],
    ['KANZLEI', 'exists', null],
    ['104', 'problem', 'Stunden pro Monat unklar („viel“)'],
    ['105', 'problem', 'Entweder Stundensatz oder Pauschale, nicht beides'],
    ['102', 'problem', 'Kürzel steht schon weiter oben in der Liste'],
    ['106', 'problem', 'Name fehlt'],
  ]);
  expect((await b.db.query(`select 1 from zt_projects`)).rows.length).toBe(before.rows.length);
  const done = await read(text, false);
  expect(done.body.created).toBe(3);
  const now = new Map((await projectsFor(b.db, await b.session(owner))).projects.map((p) => [p.code, p]));
  expect(now.get('101')).toMatchObject({ name: 'Ordination Dr. Moser', customer: 'Dr. Moser', plannedMinutes: 1350, monthlyPrice: 640, rate: null, billable: true, active: true });
  expect(now.get('102')).toMatchObject({ plannedMinutes: 480, monthlyPrice: 1240.5 });
  expect(now.get('GLASREINIGUNG')).toMatchObject({ rate: 38.5, monthlyPrice: null, plannedMinutes: null });
  expect((await b.db.query(`select 1 from zt_audit_log where action = 'project.create'`)).rows.length).toBe(4);
  // sent once more nothing is there twice, also where the list has no short name
  expect((await read(text, false)).body.created).toBe(0);
});

it('takes names alone, one below the other', async () => {
  await b.as(owner);
  const { rows } = (await read('Volksschule Nord\nVolksschule Süd\nVolksschule Nord')).body;
  expect(rows.map((r: { name: string; code: string; state: string; message?: string }) => [r.name, r.code, r.state, r.message ?? null])).toEqual([
    ['Volksschule Nord', 'VOLKSSCHULE', 'new', null],
    ['Volksschule Süd', 'VOLKSSCHULE-2', 'new', null],
    ['Volksschule Nord', 'VOLKSSCHULE-3', 'problem', 'Steht schon weiter oben in der Liste'],
  ]);
  expect(await read('Kürzel;Kunde\nA;B')).toMatchObject({ status: 400, body: { error: 'Keine Spalte mit dem Namen gefunden. Bitte die Überschriften mitkopieren, z. B. Name, Kunde, Stunden pro Monat, Pauschale.' } });
  await b.as(lead);
  expect((await read('Schule')).status).toBe(401);
});
