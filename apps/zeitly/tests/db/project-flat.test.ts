import ExcelJS from 'exceljs';
import { extractText, getDocumentProxy } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as projects from '@/app/api/admin/projects/route';
import * as list from '@/app/api/admin/projects/import/route';
import * as file from '@/app/api/export/project/route';
import { billOf, costlyProjects, leftOf, projectsFor, projectTotals, reportQuery } from '@/lib/project-report';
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
  expect(costlyProjects(all, { fits: t(614), // minutes more are nothing to look at
       longer: t(645), loss: t(600, 180.5, 100), both: t(360, 120, 100), unrated: t(600, 50, 10, 60) })).toEqual([
    { id: 'loss', name: 'loss', beyond: 0, loss: 80.5 },
    { id: 'unrated', name: 'unrated', beyond: 0, loss: 40 }, // at least that much
    { id: 'both', name: 'both', beyond: 60, loss: 20 },
    { id: 'longer', name: 'longer', beyond: 45, loss: 0 },
  ]);
});

it('either by the hour or by the month, and what was left out stays', async () => {
  await b.as(owner);
  // two at the same time with the same number
  expect((await Promise.all([1, 2].map((n) => save({ code: 'DOPPELT', name: `Objekt ${n}` })))).map((r) => r.status).sort()).toEqual([201, 409]);
  await b.db.query(`delete from zt_projects where org_id = $1 and code = 'DOPPELT'`, [b.orgId]);
  const base = { id: office, code: 'KANZLEI', name: 'Kanzlei Huber', customer: 'Huber KG', billable: true };
  expect(await save({ ...base, rate: 30, monthlyPrice: 980 })).toMatchObject({ status: 400, body: { error: 'Bitte nur eines eintragen: Stundensatz, Sätze je Gruppe, Pauschale pro Monat oder Festpreis.' } });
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
  const noted = async () => (await b.db.query(`select 1 from zt_audit_log where action = 'project.create'`)).rows.length;
  const notedBefore = await noted();
  const preview = await read(text);
  expect(preview.status).toBe(200);
  expect(preview.body.rows.map((r: { code: string; state: string; message?: string }) => [r.code, r.state, r.message ?? null])).toEqual([
    ['101', 'new', null],
    ['102', 'new', null],
    ['GLASREINIGUNG', 'new', null],
    ['KANZLEI', 'exists', 'Bleibt, wie es ist'],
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
  expect((await noted()) - notedBefore).toBe(3);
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

describe('a list as companies keep it', () => {
  type Row = { code: string; name: string; state: string; message?: string; rate: number | null; monthlyPrice: number | null; plannedMinutes: number | null };
  const rows = async (text: string) => {
    await b.as(owner);
    const r = await read(text);
    return { unused: r.body.unused as string[], skipped: r.body.skipped as string[], rows: (r.body.rows ?? []) as Row[], first: r.body.rows?.[0] as Row };
  };
  it('takes as the price of the month only what says so, and names what it leaves out', async () => {
    for (const head of ['Pauschale', 'Monatspauschale', 'Pauschale (€)', 'Pauschale netto', 'Pauschale mtl.', 'Preis mtl.', 'Preis monatlich', 'Netto/Monat', '€ mtl.', 'Betrag pro Monat', '"Preis\npro Monat"', 'Preis  / Monat'])
      expect((await rows(`Objekt;${head}\nHaus am See;1200`)).first, head).toMatchObject({ monthlyPrice: 1200, rate: null });
    for (const head of ['Jahrespauschale', 'Pauschale/Jahr', 'Pauschale jährlich', 'Quartalspauschale', 'Wochenpauschale', 'Pauschale pro Einsatz', 'Materialpauschale', 'Anfahrtspauschale', 'Pauschale brutto', 'Monatspreis inkl. USt', 'Pauschale alt', 'Preis']) {
      const r = await rows(`Objekt;${head}\nHaus am See;1200`);
      expect(r.first, head).toMatchObject({ monthlyPrice: null, rate: null });
      expect(r.unused, head).toEqual([head]);
    }
    expect((await rows('Objekt;Pauschale alt;Pauschale neu;Leer\nHaus am See;1100;1200;')).unused).toEqual(['Pauschale alt', 'Pauschale neu']);
  });
  it('the same for hours, the rate and the number', async () => {
    for (const head of ['Stunden/Monat', 'Stunden mtl.', 'Monatsstd.', 'Std./Mon.', 'Monatsstunden', 'Kalk. Stunden', '"Stunden\npro Monat"']) expect((await rows(`Objekt;${head}\nHaus am See;21,6666667`)).first, head).toMatchObject({ plannedMinutes: 1300 });
    for (const head of ['Stunden/Woche', 'Wochenstunden', 'Stunden pro Jahr']) expect(await rows(`Objekt;${head}\nHaus am See;5`), head).toMatchObject({ unused: [head], first: { plannedMinutes: null } });
    for (const head of ['Stundensatz', '€/Std', 'Preis pro Stunde', 'Stundenverrechnungssatz']) expect((await rows(`Objekt;${head}\nHaus am See;38,50`)).first, head).toMatchObject({ rate: 38.5, monthlyPrice: null });
    for (const head of ['Obj.-Nr.', 'Objekt-ID', 'Objektnummer', 'Nr.']) expect((await rows(`${head};Objekte\n4711;Haus am See`)).first, head).toMatchObject({ code: '4711', name: 'Haus am See' });
    // a number under "Projekt" beside a name is its number
    expect((await rows('Projekt;Bezeichnung\n4711;Stiege Lindengasse')).first).toMatchObject({ code: '4711', name: 'Stiege Lindengasse' });
    expect(await rows('Objekt;Bezeichnung\nHaus am See;Stiege')).toMatchObject({ unused: ['Bezeichnung'], first: { name: 'Haus am See' } });
  });
  it('leaves totals out and reads the numbers of Excel', async () => {
    const r = await rows('Objekt\tStunden/Monat\tPauschale\tStundensatz\nA-Haus\t8\t640,-\t0,00\nB-Haus\t8\t€ 1.240,--\t-   €\nC-Haus\t0\t0,00\t38\n\nSumme\t16\t1880\t\nGesamt:\t16\t\t');
    expect(r.rows.map((x) => [x.name, x.state, x.monthlyPrice, x.rate, x.plannedMinutes])).toEqual([['A-Haus', 'new', 640, null, 480], ['B-Haus', 'new', 1240, null, 480], ['C-Haus', 'new', null, 38, null]]);
    for (const head of ['Objekte', 'Objekte:']) expect((await rows(`${head}\nVolksschule Ost, Hauptstraße 5\nGesamtschule`)).rows.map((x) => x.name)).toEqual(['Volksschule Ost, Hauptstraße 5', 'Gesamtschule']);
    expect((await rows('Volksschule Ost, Hauptstraße 5\nHort')).rows.map((x) => x.name)).toEqual(['Volksschule Ost, Hauptstraße 5', 'Hort']);
  });
  it('a dot before three digits is for thousands, never a fraction', async () => {
    const r = await rows('Objekt\tPauschale\nA-Dot\t1.500\nB-Dot\t12.000\nC-Dot\t1.500,00\nD-Dot\t1.500 €\nE-Dot\t1,250');
    expect(r.rows.map((x) => [x.state, x.monthlyPrice])).toEqual([['new', 1500], ['new', 12000], ['new', 1500], ['new', 1500], ['problem', null]]);
    // 1,200 hours or 1 h 12: nobody can tell
    expect((await rows('Objekt\tStunden/Monat\nA-Dot\t1.200')).first).toMatchObject({ state: 'problem' });
  });
  it('finds the headings below a title, and says so when there are none', async () => {
    for (const title of ['Objekte', 'Objekte\t\t', 'Unsere Objekte 2026\t\t', 'Objektliste\n\nStand 1.1.2027'])
      expect((await rows(`${title}\nNr\tObjekt\tKunde\n71\tHaus Anna\tX`)).rows, title).toMatchObject([{ code: '71', name: 'Haus Anna', customer: 'X' }]);
    await b.as(owner);
    expect((await read('Objekte\t\t\n71\tHaus Anna\tX')).status).toBe(400);
  });
  it('a total below a list with numbers changes nothing above it', async () => {
    const r = await rows('Projekt;Bezeichnung;Stunden/Monat\n1001;Stiegenhaus;10\n1002;Hof;5\nSumme;;15');
    expect(r.rows.map((x) => [x.code, x.name])).toEqual([['1001', 'Stiegenhaus'], ['1002', 'Hof']]);
    expect(r).toMatchObject({ unused: [], skipped: ['Summe'] });
  });
  it('reads the usual ways to say net and a month', async () => {
    for (const head of ['Pauschale exkl. USt', 'Pauschale exkl. MwSt.', 'Monatspreis exkl. MwSt', 'Pauschale zzgl. 20 % USt', 'Monatliche Pauschale', 'mtl. Pauschale', 'Pauschale p.m.', 'Pauschale/M', 'Nettopauschale', 'Netto-Pauschale', 'Monatspreis netto'])
      expect((await rows(`Objekt;${head}\nHaus am See;1200`)).first, head).toMatchObject({ monthlyPrice: 1200 });
    for (const head of ['Stundensatz exkl. USt', 'Regiestundensatz', 'Stundensatz netto']) expect((await rows(`Objekt;${head}\nHaus am See;38`)).first, head).toMatchObject({ rate: 38 });
    for (const head of ['Std/M', 'Stunden/M', 'h/M']) expect((await rows(`Objekt;${head}\nHaus am See;8`)).first, head).toMatchObject({ plannedMinutes: 480 });
    // what extra work costs is not what the month costs
    expect(await rows('Objekt;Pauschale;Regiestundensatz\nHaus am See;1200;38')).toMatchObject({ unused: ['Regiestundensatz'], first: { state: 'new', monthlyPrice: 1200, rate: null } });
  });
  it('takes copied cells with a comma or a line break as one name', async () => {
    for (const head of ['Objekt\n', '']) expect((await rows(`${head}"Hotel Post, Wels"\n"Haus Anna\nStiege 1"\nHof`)).rows.map((x) => x.name), head).toEqual(['Hotel Post, Wels', 'Haus Anna Stiege 1', 'Hof']);
  });
  it('leaves out totals in every form and names them, but no customer that is called so', async () => {
    const r = await rows('Objekt\tStunden/Monat\tPauschale\tStundensatz\nHaus Anna\t3\t100\t\nTotal Tankstelle Linzer Straße 12\t20\t800\t\nGesamtschule Nord\t5\t90\t\nSumme\t3\t100\t -   € \nGesamtbetrag\t\t100\t\nGesamt 3 Objekte\t28\t990\t\nZwischensumme Wien\t28\t\t');
    expect(r.rows.map((x) => x.name)).toEqual(['Haus Anna', 'Total Tankstelle Linzer Straße 12', 'Gesamtschule Nord']);
    expect(r.skipped).toEqual(['Summe', 'Gesamtbetrag', 'Gesamt 3 Objekte', 'Zwischensumme Wien']);
    expect(await rows('Objekt\nHaus Anna\nSumme')).toMatchObject({ skipped: ['Summe'], rows: [{ name: 'Haus Anna' }] });
    expect((await rows('Kunde\tObjekt\tStunden/Monat\nGesamt Immobilien GmbH\tHaus 7\t20\nTotal Austria GmbH\tHaus 8\t20')).rows.map((x) => x.name)).toEqual(['Haus 7', 'Haus 8']);
  });
  it('the rate for extra work never stands for the usual one', async () => {
    for (const head of ['Regiestundensatz;Stundensatz', 'Regiestundensatz;Stundensatz;Pauschale']) expect(await rows(`Objekt;${head}\nHaus am See;48;36,50`), head).toMatchObject({ unused: ['Regiestundensatz'], first: { rate: 36.5 } });
  });
  it('loses no line above a second table, and takes no line of the list for the headings', async () => {
    const two = await rows('Objekt\tKunde\nHaus Anna\tHuber\nHaus Berta\tMaier\nObjekt\tKunde\tStunden/Monat\nHof Linz\tHV Berger\t30');
    expect(two.rows.map((x) => x.name)).toEqual(expect.arrayContaining(['Haus Anna', 'Haus Berta', 'Hof Linz']));
    expect((await rows('Objekt\tVerrechnung\tKundenart\nStiege Lindengasse 4\tPauschale\tHausverwaltung\nHof\tStundensatz\tFirma')).rows.map((x) => x.name)).toEqual(['Stiege Lindengasse 4', 'Hof']);
    expect((await rows('Hotel Post, Wels\nBaustelle, Linz\nHof Ost, Steyr')).rows.map((x) => x.name)).toEqual(['Hotel Post, Wels', 'Baustelle, Linz', 'Hof Ost, Steyr']);
  });
  it('objects that are called by a number are names where nothing else is known', async () => {
    for (const [list, names] of [['Objekt\tAdresse\nHaus 1\tRing 2\nHaus 2\tRing 4', ['Haus 1', 'Haus 2']], ['Objekt\tStunden/Woche\nTop 12\t3\nB7\t4', ['Top 12', 'B7']], ['Projekt\tBeschreibung\n2026-014\tUmbau\n2026-015\tZubau', ['2026-014', '2026-015']], ['Lfd. Nr.\tObjekt\tAdresse\n1\tHof 3a\tRing 2', ['Hof 3a']]] as const)
      expect((await rows(list)).rows.map((x) => x.name), list).toEqual(names);
  });
  it('knows a total by its word, whatever unit stands beside it', async () => {
    for (const total of ['Summe\tEUR 1.300,00', 'Gesamt\t300 €/Monat', 'Summe\t2 Objekte', 'Gesamt Linz\t100', 'Gesamt Reinigung\t100', 'Gesamt Jänner\t100', 'Gesamt (netto)\t100', 'Gesamt/Monat\t100', 'Gesamt exkl. USt\t100', 'Gesamtergebnis\t100', 'Stunden gesamt\t100', 'Durchschnitt\t100', 'Anzahl\t2', 'Total netto\t100']) {
      const r = await rows(`Objekt\tPauschale\nHaus Anna\tEUR 1.100,00\n${total}`);
      expect([r.rows.map((x) => [x.name, x.monthlyPrice]), r.skipped], total).toEqual([[['Haus Anna', 1100]], [total.split('\t')[0]]]);
    }
    expect((await rows('Objekt\tPauschale\nGesamt Immobilien GmbH\t100\nGesamt Immobilien\t')).rows.map((x) => x.name)).toEqual(['Gesamt Immobilien GmbH', 'Gesamt Immobilien']);
  });
  it('asks where a dot cannot be for thousands', async () => {
    expect((await rows('Objekt\tStundensatz\nHaus Anna\t9.125')).first).toMatchObject({ state: 'problem', rate: null });
    expect((await rows('Objekt\tPauschale\nHaus Anna\t812.505')).first).toMatchObject({ state: 'problem', monthlyPrice: null });
  });
  it('knows what it created before, however the name was spaced', async () => {
    await b.db.query(`insert into zt_projects (org_id, code, name) values ($1,'ALTBAU','Altbau  Ring\nStiege 2')`, [b.orgId]);
    expect((await rows('Objekt\tPauschale\n"Altbau  Ring\nStiege 2"\t')).first).toMatchObject({ state: 'exists', code: 'ALTBAU' });
    await b.db.query(`delete from zt_projects where code = 'ALTBAU'`);
  });
  it('says that what is there stays as it is, also under another number', async () => {
    const r = await rows('Nr;Objekt;Kunde;Pauschale\nKANZLEI;Kanzlei Huber;Huber KG;1100\n900;Kanzlei Huber;Huber KG;980');
    expect(r.rows.map((x) => [x.state, x.message])).toEqual([
      ['exists', 'Bleibt, wie es ist. Preis oder Stunden sind dort anders, das änderst du beim Projekt selbst.'],
      ['problem', 'Gibt es schon als „KANZLEI“'],
    ]);
  });
});

it('a month that is not over has nothing left yet', () => {
  const p = { rate: null, helperRate: null, travelRate: null, monthlyPrice: 980 };
  const bill = billOf(p, [{ type: 'work', minutes: 240, helper: false }], '2026-09-01', '2026-09-30');
  expect(leftOf(bill, { cost: 80, unrated: 0 }, '2026-09-30', '2026-09-15')).toBeNull();
  expect(leftOf(bill, { cost: 80, unrated: 0 }, '2026-09-30', '2026-09-30')).toBeNull();
  expect(leftOf(bill, { cost: 80, unrated: 0 }, '2026-09-30', '2026-10-01')).toBe(900);
  expect(leftOf(bill, { cost: 80, unrated: 60 }, '2026-09-30', '2026-10-01')).toBeNull();
  const byHour = billOf({ ...p, monthlyPrice: null, rate: 30 }, [{ type: 'work', minutes: 240, helper: false }], '2026-09-01', '2026-09-30');
  expect(leftOf(byHour, { cost: 80, unrated: 0 }, '2026-09-30', '2026-09-15')).toBe(40);
});
