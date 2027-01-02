import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as projects from '@/app/api/admin/projects/route';
import * as list from '@/app/api/admin/projects/import/route';
import { billOf, projectProgress, projectsFor, tightBudgets } from '@/lib/project-report';
import { listProjects } from '@/lib/repo';

/** Projects of a planning office: so many hours for the whole of it, and often a fixed fee. */
let b: Bench;
let owner: string, lead: string, kern: string, auer: string, school: string, hall: string;
const save = (body: object) => b.call(projects.POST, { body });
const read = async (text: string, dryRun = true) => (await b.call(list.POST, { body: { text, dryRun } })).body;
const book = (user: string, date: string, minutes: number, project: string, more = '') => b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, project_id, source, created_by${more && ', type'}) values ($1,$2,$3,$4,$5,'manual',$2${more && `,'${more}'`})`, [b.orgId, user, date, minutes, project]);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-05T09:00:00Z') });
  b = await createBench();
  owner = await b.addUser('owner', 'Theresa Wallner');
  lead = await b.addUser('manager', 'Miriam Auer', { hourlyCost: 60 });
  kern = await b.addUser('employee', 'Sophie Kern', { hourlyCost: 40 }, lead);
  auer = await b.addUser('employee', 'Emir Hadzic', {});
  await b.as(owner);
  school = (await save({ code: '2604', name: 'Schulzubau', customer: 'Stadtgemeinde', fixedPrice: 20_000, budgetMinutes: 30_000, priorMinutes: 6000 })).body.project.id;
  hall = (await save({ code: '2607', name: 'Halle', rate: 110, budgetMinutes: 7200 })).body.project.id;
  // over several months, one of them approved with another rounding
  for (const [who, date, minutes] of [[kern, '2026-03-03', 9000], [kern, '2026-09-07', 9000], [lead, '2026-10-01', 600]] as const) await book(who, date, minutes, school);
  await book(kern, '2026-10-02', 60, school, 'oncall'); // standby is no work on it
  await book(auer, '2026-09-08', 7500, hall);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

it('counts everything that was ever booked on a project, and what was done before', async () => {
  const s = await b.session(owner);
  const { projects: all } = await projectsFor(b.db, s);
  expect(all.find((p) => p.id === school)).toMatchObject({ rate: null, monthlyPrice: null, fixedPrice: 20_000, budgetMinutes: 30_000, priorMinutes: 6000 });
  const progress = await projectProgress(b.db, s.org, all);
  expect(progress[school]).toEqual({ minutes: 18_600, prior: 6000, budget: 30_000, cost: 12_600, unrated: 0, fixedPrice: 20_000 });
  expect(progress[hall]).toMatchObject({ minutes: 7500, prior: 0, budget: 7200, cost: 0, unrated: 7500, fixedPrice: null });
  // nothing to say about one without a budget or a fee
  const plain = (await save({ code: 'INT', name: 'Intern' })).body.project.id;
  await book(kern, '2026-09-09', 60, plain);
  expect((await projectProgress(b.db, s.org, (await projectsFor(b.db, s)).projects))[plain]).toBeUndefined();
});

it('names the running projects whose hours are nearly used up, the worst first', async () => {
  const p = (id: string, active = true) => ({ id, name: id, active }) as never;
  const g = (minutes: number, budget: number | null, prior = 0) => ({ minutes, prior, budget, cost: 0, unrated: 0, fixedPrice: null });
  expect(tightBudgets([p('half'), p('nearly'), p('over'), p('done', false), p('open')], { half: g(300, 600), nearly: g(400, 600, 100), over: g(700, 600), done: g(700, 600), open: g(900, null) })).toEqual([
    { id: 'over', name: 'over', used: '117 %', left: -100 },
    { id: 'nearly', name: 'nearly', used: '83 %', left: 100 },
  ]);
});

it('a fixed fee is not billed by the hour, and only one kind of price is kept', async () => {
  await b.as(owner);
  const p = (await projectsFor(b.db, await b.session(owner))).projects.find((x) => x.id === school)!;
  expect(billOf(p, [{ type: 'work', minutes: 600, helper: false }], '2026-09-01', '2026-09-30')).toBeNull();
  const base = { id: school, code: '2604', name: 'Schulzubau', customer: 'Stadtgemeinde' };
  const one = { status: 400, body: { error: 'Bitte nur eines eintragen: Stundensatz, Sätze je Gruppe, Pauschale pro Monat oder Festpreis.' } };
  expect(await save({ ...base, rate: 98 })).toMatchObject(one);
  expect(await save({ ...base, monthlyPrice: 980 })).toMatchObject(one);
  // a page from before leaves it all as it is
  expect((await save(base)).body.project).toMatchObject({ fixed_price: expect.stringMatching(/^20000/), budget_minutes: 30_000, prior_minutes: 6000 });
  for (const wrong of [{ fixedPrice: -1 }, { budgetMinutes: 1.5 }, { priorMinutes: -5 }]) expect((await save({ ...base, ...wrong })).status).toBe(400);
});

it('whoever leads a team sees the hours of the project, but neither the fee nor what it cost', async () => {
  const s = await b.session(lead);
  const { projects: all } = await projectsFor(b.db, s);
  expect(all.find((p) => p.id === school)).toMatchObject({ fixedPrice: null, budgetMinutes: 30_000 });
  const mine = (await projectProgress(b.db, s.org, all))[school];
  expect(mine).toMatchObject({ minutes: 18_600, budget: 30_000, fixedPrice: null });
  expect(JSON.stringify(await listProjects(b.db, b.orgId))).not.toMatch(/fixed|budget|prior/);
});

it('reads the list of an office: fee, hours for the whole project and what was done so far', async () => {
  await b.as(owner);
  const r = await read('Projektnr.\tProjekt\tAuftraggeber\tHonorar netto\tStundenbudget\tBisher geleistet (h)\tStundensatz\n2610\tWohnbau\tGBV\t48.000,00\t520\t210,5\t\n2611\tStatik Nord\tMeier\t\t120\t\t110,00\n2612\tBeides\tX\t100\t\t\t90');
  expect(r.unused).toEqual([]);
  expect(r.rows.map((x: Record<string, unknown>) => [x.state, x.fixedPrice, x.budgetMinutes, x.priorMinutes, x.rate])).toEqual([
    ['new', 48_000, 31_200, 12_630, null],
    ['new', null, 7200, null, 110],
    ['problem', 100, null, null, 90],
  ]);
  // next to a fee "Sollstunden" are those of the whole project, next to a price of the month those of the month
  expect((await read('Projekt\tFestpreis\tSollstunden\nA\t9.000\t100')).rows[0]).toMatchObject({ fixedPrice: 9000, budgetMinutes: 6000, plannedMinutes: null });
  expect((await read('Objekt\tPauschale\tSollstunden\nA\t900\t30')).rows[0]).toMatchObject({ monthlyPrice: 900, plannedMinutes: 1800, budgetMinutes: null });
  for (const [h, key] of [['Auftragssumme (exkl. USt.)', 'fixedPrice'], ['Fixhonorar', 'fixedPrice'], ['Pauschalhonorar €', 'fixedPrice'], ['Budgetstunden', 'budgetMinutes'], ['Budget (h)', 'budgetMinutes'], ['Std. Budget', 'budgetMinutes'], ['Ist-Stunden', 'priorMinutes'], ['Stunden bisher', 'priorMinutes'], ['verbrauchte Stunden', 'priorMinutes']])
    expect((await read(`Projekt\t${h}\nA\t50`)).rows[0][key], h).toBe(key === 'fixedPrice' ? 50 : 3000);
  // money or hours, and with tax: that is not certain
  for (const h of ['Budget', 'Honorar brutto', 'Honorar alt', 'Honorar 2026 pro Jahr', 'Honorarzone']) expect((await read(`Projekt\tKunde\t${h}\nA\tK\t50`)).unused, h).toEqual([h]);
  expect((await read('Projekt\tStundenbudget\tHonorar netto\n2610 Neu\t10\t500', false)).created).toBe(1);
  expect((await projectsFor(b.db, await b.session(owner))).projects.find((p) => p.name === '2610 Neu')).toMatchObject({ billable: true, fixedPrice: 500, budgetMinutes: 600 });
});
