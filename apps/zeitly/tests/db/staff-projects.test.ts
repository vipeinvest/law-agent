import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as org from '@/app/api/admin/org/route';
import * as projects from '@/app/api/projects/route';
import { billableMonths, projectsFor } from '@/lib/project-report';
import * as unused from '@/app/api/admin/projects/unused/route';

/** A workshop gets new jobs every day: whoever works on one enters it. */
let b: Bench;
let gabor: string, emre: string, owner: string;
const add = (body: object) => b.call(projects.POST, { body });
const allow = async (on: boolean) => {
  await b.as(owner);
  expect((await b.call(org.PATCH, { body: { staffProjects: on } })).status).toBe(200);
};
const all = async () => (await b.db.query<{ code: string; name: string; customer: string | null; active: boolean }>(`select code, name, customer, active from zt_projects where org_id = $1 order by created_at, code`, [b.orgId])).rows;

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Sabine Huber');
  gabor = await b.addUser('employee', 'Gábor Kovács');
  emre = await b.addUser('employee', 'Emre Yılmaz');
});
beforeEach(async () => {
  await b.db.query(`delete from zt_time_entries where org_id = $1`, [b.orgId]);
  await b.db.query(`delete from zt_projects where org_id = $1`, [b.orgId]);
  await allow(true);
  await b.as(gabor);
});
afterAll(() => b.close());

it('somebody enters a job, and a second person gets the same one', async () => {
  const first = await add({ name: '  W-12345A ', customer: ' Fam. Berger ' });
  expect(first.status).toBe(201);
  expect(first.body.project).toEqual({ id: expect.any(String), code: 'W-12345A', name: 'W-12345A' });
  await b.as(emre);
  const again = await add({ name: 'w-12345a' });
  expect([again.status, again.body.project.id, again.body.known]).toEqual([200, first.body.project.id, true]);
  expect(await all()).toEqual([{ code: 'W-12345A', name: 'W-12345A', customer: 'Fam. Berger', active: true }]);
  const { rows } = await b.db.query<{ actor_id: string }>(`select actor_id from zt_audit_log where org_id = $1 and action = 'project.create'`, [b.orgId]);
  expect(rows.map((r) => r.actor_id)).toEqual([gabor]);
});

it('a long name gets a short code of its own', async () => {
  const long = 'Motortausch und Zahnriemen VW Golf VII Baujahr 2016';
  expect((await add({ name: `${long} Berger` })).body.project.code).toBe('MOTORTAUSCH UND ZAHNRIEMEN VW');
  expect((await add({ name: `${long} Maier` })).body.project.code).toBe('MOTORTAUSCH UND ZAHNRIEMEN V 2');
  expect(await all()).toHaveLength(2);
});

it('a job that is closed is not opened again by everybody', async () => {
  await b.db.query(`insert into zt_projects (org_id, code, name, active) values ($1,'7','Bremsen Berger',false)`, [b.orgId]);
  const r = await add({ name: 'Bremsen Berger' });
  expect([r.status, r.body.error]).toEqual([409, '„Bremsen Berger“ ist schon abgeschlossen. Bitte wende dich an deine Führungskraft.']);
});

it('only where the company has allowed it; who runs it always may', async () => {
  await allow(false);
  expect((await add({ name: 'Vom Büro' })).status).toBe(201);
  await b.as(gabor);
  const r = await add({ name: 'Von mir' });
  expect([r.status, r.body.error]).toEqual([403, 'Neue Aufträge legt bei euch die Verwaltung an.']);
  expect((await add({ name: '   ' })).status).toBe(400);
});

it('new jobs get the usual rate of the company, which only the office sees', async () => {
  await b.as(owner);
  expect((await b.call(org.PATCH, { body: { staffProjectRate: 98.5 } })).status).toBe(200);
  await b.as(gabor);
  const r = await add({ name: 'Pickerl Berger' });
  expect(r.body.project).toEqual({ id: expect.any(String), code: 'PICKERL BERGER', name: 'Pickerl Berger' });
  expect((await b.db.query(`select hourly_rate::float as rate, billable from zt_projects where org_id = $1`, [b.orgId])).rows).toEqual([{ rate: 98.5, billable: true }]);
  await b.as(owner);
  expect((await b.call(org.PATCH, { body: { staffProjectRate: null } })).status).toBe(200);
  await add({ name: 'Ohne Satz' });
  expect((await b.db.query(`select hourly_rate as rate, billable from zt_projects where name = 'Ohne Satz'`)).rows).toEqual([{ rate: null, billable: false }]);
});

it('closes at once what nobody has booked on for long', async () => {
  const at = (days: number) => `now() - interval '${days} days'`;
  for (const [code, made] of [['ALT', 90], ['NEU', 3], ['LAUFEND', 90], ['PAUSCHAL', 90]] as const) await b.db.query(`insert into zt_projects (org_id, code, name, created_at, monthly_price) values ($1,$2,$2,${at(made)},${code === 'PAUSCHAL' ? 500 : 'null'})`, [b.orgId, code]);
  await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, source, created_by, project_id) select $1, $2, (now() - interval '10 days')::date, ${at(10)}, ${at(10)} + interval '1 hour', 'manual', $2, id from zt_projects where org_id = $1 and code = 'LAUFEND'`, [b.orgId, gabor]);
  expect((await b.call(unused.POST, { body: { days: 60 } })).status).toBe(401);
  await b.as(owner);
  const look = await b.call(unused.POST, { body: { days: 60, dryRun: true } });
  expect(look.body.projects.map((p: { code: string }) => p.code)).toEqual(['ALT']);
  expect((await all()).every((p) => p.active)).toBe(true);
  expect((await b.call(unused.POST, { body: { days: 60, ids: look.body.projects.map((p: { id: string }) => p.id) } })).body.closed).toBe(1);
  expect((await all()).filter((p) => !p.active).map((p) => p.code)).toEqual(['ALT']);
});

it('how much of the time can be billed, month by month, of those who work on jobs', async () => {
  const job = async (code: string, billable: boolean) => (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name, billable) values ($1,$2,$2,$3) returning id`, [b.orgId, code, billable])).rows[0].id;
  const [golf, yard] = [await job('GOLF', true), await job('HOF', false)];
  const work = (user: string, date: string, minutes: number, project: string | null, type = 'work') => b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, type, project_id, source, created_by) values ($1,$2,$3,$4,$5,$6,'manual',$2)`, [b.orgId, user, date, minutes, type, project]);
  await work(gabor, '2026-10-05', 360, golf);
  await work(gabor, '2026-10-05', 60, yard);
  await work(gabor, '2026-10-06', 60, null);
  await work(gabor, '2026-10-06', 600, null, 'oncall'); // no work
  await work(emre, '2026-10-06', 480, null); // in the office this month
  await work(emre, '2026-12-01', 480, golf);
  await b.as(owner);
  const { projects: all } = await projectsFor(b.db, await b.session(owner));
  expect(await billableMonths(b.db, await b.org(), '2026-10-01', '2026-12-31', all)).toEqual([
    { month: '2026-10', billable: 360, total: 480 },
    { month: '2026-12', billable: 480, total: 480 },
  ]);
});
