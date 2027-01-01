import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as route from '@/app/api/admin/staffing/route';
import * as departments from '@/app/api/admin/departments/route';
import { staffingWeek } from '@/lib/staffing';

/** What a place needs at least is said once; the roster then names the hours where somebody is missing. */
let b: Bench;
let owner: string, lead: string, guard: string, other: string, gate: string, shop: string, kitchen: string;
const MONDAY = '2027-03-01';
const RULE = { days: [1, 2], start: '18:00', end: '06:00', people: 1, holidays: false };
const week = async (who: string) => staffingWeek(b.db, await b.session(who), MONDAY);
const texts = async (who: string) => (await week(who)).gaps.map((g) => `${g.date} ${g.start}-${g.end} ${g.missing}`);
const save = (body: object) => b.call(route.POST, { body });
const shift = (userId: string | null, date: string, start: string, end: string, more: { project?: string; removed?: boolean } = {}) =>
  b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, project_id, removed, status) values ($1,$2,$3,$4,$5,$6,$7,$8)`, [b.orgId, userId, date, start, end, more.project ?? null, more.removed ?? false, userId ? 'published' : 'draft']);

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
  lead = await b.addUser('manager', 'Lena Leitung');
  other = await b.addUser('manager', 'Otto Anders');
  guard = await b.addUser('employee', 'Gerd Wache', {}, lead);
  const dep = async (name: string) => (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,$2) returning id`, [b.orgId, name])).rows[0].id;
  [shop, kitchen] = [await dep('Verkauf'), await dep('Küche')];
  await b.db.query(`update zt_users set department_id = $2 where id = $1`, [guard, shop]);
  gate = (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name) values ($1,'WS','Werk Süd') returning id`, [b.orgId])).rows[0].id;
});
afterAll(() => b.close());

it('names the hours without anybody, whoever plans them, and an open shift fills them', async () => {
  b.as(owner);
  expect((await save({ ...RULE, projectId: gate })).status).toBe(201);
  expect(await texts(owner)).toEqual(['2027-03-01 18:00-06:00 1', '2027-03-02 18:00-06:00 1']);
  await shift(guard, MONDAY, '18:00', '06:00', { project: gate });
  await shift(guard, '2027-03-02', '18:00', '06:00'); // somewhere else
  await shift(other, '2027-03-02', '18:00', '23:00', { project: gate, removed: true });
  expect(await texts(owner)).toEqual(['2027-03-02 18:00-06:00 1']);
  // it stands in the plan as an open shift then
  await shift(null, '2027-03-02', '18:00', '00:00', { project: gate });
  expect(await texts(owner)).toEqual(['2027-03-03 00:00-06:00 1']);
});
it('shows managers what concerns their people', async () => {
  // somebody of the team is planned there
  expect((await week(lead)).rules).toHaveLength(1);
  expect((await week(other)).rules).toHaveLength(0);
  b.as(lead);
  expect((await save({ ...RULE, departmentId: shop })).status).toBe(201);
  expect((await save({ ...RULE, departmentId: kitchen })).status).toBe(403);
  const mine = (await week(lead)).rules.find((r) => r.departmentId === shop)!;
  // a shift counts for the department of the person
  expect((await week(lead)).gaps.filter((g) => g.ruleId === mine.id)).toEqual([]);
  b.as(other);
  expect((await save({ ...RULE, id: mine.id, people: 2, departmentId: shop })).status).toBe(404);
  expect((await b.call(route.DELETE, { body: { id: mine.id } })).status).toBe(404);
  b.as(guard);
  expect((await save({ ...RULE })).status).toBe(401);
});
it('is changed and taken out with a word in the log, and goes with its department', async () => {
  b.as(lead);
  const mine = (await week(lead)).rules.find((r) => r.departmentId === shop)!;
  expect((await save({ ...RULE, id: mine.id, people: 2, departmentId: shop })).status).toBe(200);
  expect((await week(lead)).gaps.filter((g) => g.ruleId === mine.id)).toHaveLength(2);
  b.as(owner);
  await b.call(departments.DELETE, { body: { id: shop } });
  const rest = (await week(owner)).rules;
  expect(rest.map((r) => r.projectId)).toEqual([gate]);
  expect((await b.call(route.DELETE, { body: { id: rest[0].id } })).status).toBe(200);
  expect(await week(owner)).toEqual({ rules: [], gaps: [] });
  const log = await b.db.query<{ action: string }>(`select action from zt_audit_log where org_id = $1 and entity = 'staffing' order by id`, [b.orgId]);
  expect(log.rows.map((r) => r.action).sort()).toEqual(['staffing.create', 'staffing.create', 'staffing.delete', 'staffing.update']);
});
it('refuses what makes no sense', async () => {
  b.as(owner);
  for (const wrong of [{ days: [] }, { people: 0 }, { start: '25:00' }, { days: [8] }, { projectId: gate, departmentId: kitchen }, { projectId: owner }]) expect((await save({ ...RULE, ...wrong })).status, JSON.stringify(wrong)).toBe(400);
});
