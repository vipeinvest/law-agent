import { extractText, getDocumentProxy } from 'unpdf';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as groups from '@/app/api/admin/rate-groups/route';
import * as projects from '@/app/api/admin/projects/route';
import * as file from '@/app/api/export/project/route';
import { listRateGroups } from '@/lib/rate-groups';
import { billOf, groupless, projectReport, projectsFor, projectTotals, reportQuery } from '@/lib/project-report';

/** A planning office: whoever leads costs the customer more than whoever draws. */
let b: Bench;
let owner: string, lead: string, kern: string, hadzic: string, project: string;
const [LEADS, DRAWS] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const SEPTEMBER = ['2026-09-01', '2026-09-30'] as const;
const put = (body: object) => b.call(groups.PUT, { body: { groups: [], removed: [], people: [], ...body } });
const save = (body: object) => b.call(projects.POST, { body });
/** The list for the customer, as the browser gets it. */
async function paper(names: boolean): Promise<string> {
  const q = `id=${project}&${reportQuery(...SEPTEMBER, { names, notes: true, times: false, travel: true, amounts: true })}`;
  const res = await (file.GET as unknown as (r: Request, c: object) => Promise<Response>)(new Request(`http://localhost/api/export/project?${q}`), { params: {} });
  return (await extractText(await getDocumentProxy(new Uint8Array(await res.arrayBuffer())), { mergePages: true })).text;
}
const report = async () => projectReport(b.db, await b.org(), project, ...SEPTEMBER);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-05T09:00:00Z') });
  b = await createBench();
  owner = await b.addUser('owner', 'Theresa Wallner');
  lead = await b.addUser('manager', 'Miriam Auer', { hourlyCost: 60 });
  kern = await b.addUser('employee', 'Sophie Kern', { hourlyCost: 40 }, lead);
  hadzic = await b.addUser('employee', 'Emir Hadzic', { hourlyCost: 45 }, lead);
  await b.as(owner);
  project = (await save({ code: '2604', name: 'Schulzubau', customer: 'Stadtgemeinde', billable: true, byGroup: true })).body.project.id;
  for (const [who, date, minutes, type] of [[lead, '2026-09-07', 600, 'work'], [kern, '2026-09-08', 450, 'work'], [kern, '2026-09-09', 120, 'travel']] as const)
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, project_id, source, created_by, type) values ($1,$2,$3,$4,$5,'manual',$2,$6)`, [b.orgId, who, date, minutes, project, type]);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

it('keeps groups with a rate and who belongs to them, for admins only', async () => {
  await b.as(lead);
  expect((await put({})).status).toBe(401);
  await b.as(owner);
  expect((await put({ groups: [{ id: LEADS, name: ' Projektleitung ', rate: 120 }, { id: DRAWS, name: 'Zeichnung', rate: 75.5 }], people: [{ id: lead, groupId: LEADS }] })).status).toBe(200);
  expect(await listRateGroups(b.db, b.orgId)).toEqual([{ id: LEADS, name: 'Projektleitung', rate: 120 }, { id: DRAWS, name: 'Zeichnung', rate: 75.5 }]);
  expect(await put({ groups: [{ id: DRAWS, name: 'projektleitung', rate: 1 }] })).toMatchObject({ status: 409, body: { error: 'Zwei Gruppen heißen „projektleitung“.' } });
  for (const wrong of [{ groups: [{ id: LEADS, name: '', rate: 1 }] }, { groups: [{ id: LEADS, name: 'A', rate: -1 }] }, { groups: [{ id: 'x', name: 'A', rate: 1 }] }]) expect((await put(wrong)).status).toBe(400);
});

it('there is no amount as long as somebody on the project has no group', async () => {
  const p = (await projectsFor(b.db, await b.session(owner))).projects[0];
  expect(p).toMatchObject({ byGroup: true, rate: null });
  const r = await report();
  expect(billOf(p, r.lines, ...SEPTEMBER)).toBeNull();
  expect(groupless(p, r.lines)).toEqual(['Sophie Kern']);
  expect((await projectTotals(b.db, await b.org(), ...SEPTEMBER, undefined, [p]))[project].billed).toBeNull();
});

it('bills each group with its rate, the dearest first', async () => {
  await b.as(owner);
  await put({ people: [{ id: kern, groupId: DRAWS }] });
  const p = (await projectsFor(b.db, await b.session(owner))).projects[0];
  const r = await report();
  expect(groupless(p, r.lines)).toEqual([]);
  expect(billOf(p, r.lines, ...SEPTEMBER)).toEqual({ amount: 1917.25, parts: [{ label: 'Projektleitung', minutes: 600, rate: 120, amount: 1200 }, { label: 'Zeichnung', minutes: 570, rate: 75.5, amount: 717.25 }] });
  // the way has a price of its own where there is one
  expect(billOf({ ...p, travelRate: 50 }, r.lines, ...SEPTEMBER)).toMatchObject({ amount: 1866.25, parts: [{ amount: 1200 }, { minutes: 450, amount: 566.25 }, { label: 'Reisezeit', minutes: 120, amount: 100 }] });
  expect((await projectTotals(b.db, await b.org(), ...SEPTEMBER, undefined, [p]))[project]).toMatchObject({ billed: 1917.25, cost: 980 });
  const pdf = await paper(false);
  expect(pdf).toContain('Projektleitung: 10 h × 120,00 €');
  expect(pdf).toContain('Zeichnung: 9,5 h × 75,50 €');
  expect(pdf).not.toMatch(/Kern|Auer/);
});

it('whoever leads a team sees no rates', async () => {
  expect((await projectsFor(b.db, await b.session(lead))).projects[0]).toMatchObject({ byGroup: false, rate: null });
  await b.as(lead);
  expect(await paper(true)).not.toMatch(/€|Projektleitung/);
});

it('either by group or another price, and nobody of another company', async () => {
  await b.as(owner);
  const base = { id: project, code: '2604', name: 'Schulzubau', customer: 'Stadtgemeinde', billable: true };
  expect(await save({ ...base, rate: 90 })).toMatchObject({ status: 400 });
  expect((await save({ ...base, rate: 90, byGroup: false })).body.project).toMatchObject({ by_group: false });
  expect((await save({ ...base, byGroup: true })).body.project).toMatchObject({ by_group: true, hourly_rate: null });
  const { rows: [other] } = await b.db.query<{ id: string }>(`insert into zt_orgs (name, slug) values ('Fremd', 'fremd') returning id`);
  const { rows: [{ id: stranger }] } = await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name, role) values ($1, 'x@fremd.at', 'Fremde Person', 'employee') returning id`, [other.id]);
  expect((await put({ people: [{ id: stranger, groupId: LEADS }] })).status).toBe(404);
  expect((await put({ people: [{ id: kern, groupId: '33333333-3333-4333-8333-333333333333' }] })).status).toBe(404);
  // nor the group of one
  await b.db.query(`insert into zt_rate_groups (id, org_id, name, rate) values ('33333333-3333-4333-8333-333333333333', $1, 'Fremd', 5)`, [other.id]);
  expect((await put({ groups: [{ id: '33333333-3333-4333-8333-333333333333', name: 'Unser', rate: 1 }] })).status).toBe(404);
  // a group that is gone leaves its people without one
  await put({ removed: [DRAWS] });
  const p = (await projectsFor(b.db, await b.session(owner))).projects[0];
  expect(groupless(p, (await report()).lines)).toEqual(['Sophie Kern']);
  expect(hadzic).toBeTruthy();
});
