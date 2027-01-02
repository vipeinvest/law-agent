import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());
const mails: Array<{ template: string; subject: string; text: string }> = [];
vi.mock('@/lib/mail', async (original) => ({ ...(await original<object>()), sendMail: async (m: { template: string; subject: string; text: string }) => (mails.push(m), { ok: true }) }));

import * as shifts from '@/app/api/admin/shifts/route';
import { offersFor } from '@/lib/replacement';
import { planForDays, publishWeek } from '@/lib/roster';
import { teamWeek } from '@/lib/team-roster';

/** A plan of several weeks: one shift for several people, and the weeks after this one that nobody knows of yet. */
let b: Bench;
let nina: string, anna: string, bert: string, foreign: string;
const MON = '2027-02-01';
const post = (body: object) => b.call(shifts.POST, { body });
const create = (more: object = {}) => post({ action: 'upsert', shift: { userId: anna, date: MON, start: '08:00', end: '14:00', breakMinutes: 0, ...more } });
const plan = async () =>
  (await b.db.query<{ x: string }>(`select u.name || ' ' || to_char(s.date, 'MM-DD') || ' ' || s.start_time as x from zt_shifts s join zt_users u on u.id = s.user_id where s.deleted_at is null order by 1`)).rows.map((r) => r.x);

beforeAll(async () => {
  b = await createBench();
  const boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung', { startDate: '2026-01-01' });
  anna = await b.addUser('employee', 'Anna', { startDate: '2026-01-01' }, nina);
  bert = await b.addUser('employee', 'Bert', { startDate: '2026-01-01' }, nina);
  foreign = await b.addUser('employee', 'Fritz', { startDate: '2026-01-01' }, boss);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.db.query(`delete from zt_shifts`);
  await b.as(nina);
});

it('plans several people on several days at once, nobody twice', async () => {
  expect((await create({ people: [bert, anna, bert], also: ['2027-02-03'] })).status).toBe(200);
  expect(await plan()).toEqual(['Anna 02-01 08:00', 'Anna 02-03 08:00', 'Bert 02-01 08:00', 'Bert 02-03 08:00']);
  // both parts of a split day as well
  await b.db.query(`delete from zt_shifts`);
  expect((await create({ people: [bert], second: { start: '17:00', end: '20:00', breakMinutes: 0 } })).status).toBe(200);
  expect(await plan()).toEqual(['Anna 02-01 08:00', 'Anna 02-01 17:00', 'Bert 02-01 08:00', 'Bert 02-01 17:00']);
});

it('is all or nothing: not with somebody of another team, not over a closed month', async () => {
  expect((await create({ people: [bert, foreign] })).status).toBe(404);
  await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2027,2,'approved')`, [b.orgId, bert]);
  const closed = await create({ people: [bert] });
  expect([closed.status, closed.body.error]).toEqual([409, expect.stringMatching(/^Bert: Februar 2027/)]);
  expect(await plan()).toEqual([]);
  await b.db.query(`delete from zt_periods`);
});

it('a shift that exists stays with one person', async () => {
  const id = (await create()).body.shift.id;
  expect((await create({ id, people: [bert], start: '09:00' })).status).toBe(200);
  expect(await plan()).toEqual(['Anna 02-01 09:00']);
});

it('names the weeks after this one that are still to be published', async () => {
  await create({ also: ['2027-02-09', '2027-02-11', '2027-02-22'] });
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,'2027-03-01','08:00','12:00',0,'office','draft',$2)`, [b.orgId, foreign]);
  // taken over from another team: only an admin can publish that
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, published, created_by) values ($1,$2,'2027-03-08','08:00','12:00',0,'office','draft',$3,$2)`, [b.orgId, anna, JSON.stringify({ userId: foreign, date: '2027-03-08', start: '08:00', end: '12:00', breakMinutes: 0, location: 'office' })]);
  const publish = async (monday: string) => (await post({ action: 'publish', monday, force: true, notify: false })).body;
  expect(await publish(MON)).toMatchObject({ published: 1, later: ['2027-02-08', '2027-02-22'] });
  expect(await publish('2027-02-08')).toMatchObject({ published: 2, later: ['2027-02-22'] });
  expect(await publish('2027-02-22')).toMatchObject({ published: 1, later: [] });
});

describe('work for several customers', () => {
  const project = async (code: string) => (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name) values ($1,$2,$2) returning id`, [b.orgId, code])).rows[0].id;
  let first: string, other: string;
  beforeAll(async () => {
    [first, other] = [await project('PRAXIS'), await project('SCHULE')];
  });
  const where = async () => (await b.db.query<{ x: string }>(`select s.start_time || ' ' || s.location || ' ' || coalesce(p.code, '-') as x from zt_shifts s left join zt_projects p on p.id = s.project_id where s.deleted_at is null order by 1`)).rows.map((r) => r.x);
  const second = { start: '17:00', end: '20:00', breakMinutes: 0 };
  it('the second part of a split day has a place and project of its own, or those of the first', async () => {
    await create({ projectId: first, location: 'field', second: { ...second, location: 'office', projectId: other } });
    expect(await where()).toEqual(['08:00 field PRAXIS', '17:00 office SCHULE']);
    await b.db.query(`delete from zt_shifts`);
    await create({ projectId: first, location: 'field', second });
    expect(await where()).toEqual(['08:00 field PRAXIS', '17:00 field PRAXIS']);
    await b.db.query(`delete from zt_shifts`);
    await create({ projectId: first, second: { ...second, projectId: null } });
    expect(await where()).toEqual(['08:00 office PRAXIS', '17:00 office -']);
  });
  it('so has a shift that nobody has yet', async () => {
    await post({ action: 'open', shift: { date: MON, start: '08:00', end: '14:00', breakMinutes: 0, location: 'field', projectId: first, second: { ...second, location: 'office', projectId: other } } });
    expect(await where()).toEqual(['08:00 field PRAXIS', '17:00 office SCHULE']);
  });
  it('refuses a project or place that is not there', async () => {
    expect((await create({ second: { ...second, projectId: b.orgId } })).status).toBe(400);
    expect((await create({ second: { ...second, location: 'site:Nirgends' } })).status).toBe(400);
    expect(await where()).toEqual([]);
  });
  it('a template keeps both, and goes on without a project that is gone', async () => {
    const template = (more: object) => post({ action: 'template', name: 'Runde', start: '08:00', end: '14:00', breakMinutes: 0, location: 'field', ...more });
    expect((await template({ projectId: b.orgId })).status).toBe(400);
    const { body } = await template({ projectId: first, second: { ...second, location: 'office', projectId: other } });
    expect(body.template).toMatchObject({ location: 'field', project_id: first, second_location: 'office', second_project_id: other });
    await b.db.query(`delete from zt_projects where id = $1`, [other]);
    expect((await b.db.query(`select project_id, second_project_id from zt_shift_templates`)).rows).toEqual([{ project_id: first, second_project_id: null }]);
  });
  it('everybody who reads the plan is told the project by name, also when it is closed by now', async () => {
    const praxis = (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name, active) values ($1,'DR-H','Praxis Dr. Huber',false) returning id`, [b.orgId])).rows[0].id;
    await create({ projectId: praxis });
    await b.db.query(`update zt_orgs set settings = settings || '{"teamRoster":"all"}' where id = $1`, [b.orgId]);
    mails.length = 0;
    await publishWeek(b.db, await b.session(nina), { id: nina, email: null }, MON, { force: true });
    expect(mails.find((m) => m.template === 'roster_published')!.text).toContain('Praxis Dr. Huber');
    const org = await b.org();
    expect((await planForDays(b.db, org, anna, MON, MON, []))[MON][0]).toMatchObject({ projectId: praxis, project: 'Praxis Dr. Huber' });
    expect((await teamWeek(b.db, org, await b.user(bert), MON)).days[0].shifts[0]).toMatchObject({ name: 'Anna', project: 'Praxis Dr. Huber' });
  });
  it('whoever is asked to take a shift sees the project as well', async () => {
    await create({ projectId: first });
    const sh = (await b.db.query<{ id: string }>(`select id from zt_shifts`)).rows[0].id;
    const { body } = await post({ action: 'candidates', id: sh });
    mails.length = 0;
    expect((await post({ action: 'ask', id: sh, userIds: [bert], seen: body.seen })).status).toBe(200);
    expect(mails.find((m) => m.template === 'shift_offer')!.text).toContain('PRAXIS');
    expect((await offersFor(b.db, await b.session(bert)))[0]).toMatchObject({ project: 'PRAXIS' });
  });
});

it('several weeks at once bring one mail for each person, and a week with something to look at ends it', async () => {
  const plan = async (who: string, date: string, start = '08:00', end = '16:00') => b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,$3,$4,$5,30,'office','draft')`, [b.orgId, who, date, start, end]);
  const chief = await b.addUser('owner', 'Olga Oben');
  const [anna, bert] = [await b.addUser('employee', 'Anna Abend'), await b.addUser('employee', 'Bert Berg')];
  await b.as(chief);
  for (const d of ['2027-06-01', '2027-06-08', '2027-06-15']) await plan(anna, d);
  await plan(bert, '2027-06-08');
  // 14 hours in the last week
  await plan(bert, '2027-06-22', '06:00', '20:30');
  mails.length = 0;
  const r = (await b.call(shifts.POST, { body: { action: 'publish_weeks', mondays: ['2027-05-31', '2027-06-07', '2027-06-14', '2027-06-21'] } })).body;
  expect(r).toMatchObject({ done: ['2027-05-31', '2027-06-07', '2027-06-14'], published: 4, stopped: '2027-06-21', mailed: 2, notSent: [], noAddress: [] });
  expect(mails).toHaveLength(2);
  const [toAnna, toBert] = ['Anna', 'Bert'].map((n) => mails.find((m) => m.text.includes(n))!);
  expect(toAnna.subject).toContain('Dienstplan 2027 KW 22 – 2027 KW 24');
  expect(toAnna.text.match(/Di \d+\.6\./g)).toEqual(['Di 1.6.', 'Di 8.6.', 'Di 15.6.']);
  expect(toAnna.text.match(/In .* kannst du geplante Tage/g)).toHaveLength(1);
  // a single week reads as ever
  expect(toBert.subject).toContain('Dienstplan 2027 KW 23 –');
  expect((await b.db.query(`select 1 from zt_shifts where status = 'draft' and date = '2027-06-22'`)).rows).toHaveLength(1);
  // nothing new, no mail
  expect((await b.call(shifts.POST, { body: { action: 'publish_weeks', mondays: ['2027-05-31', '2027-06-07'] } })).body).toMatchObject({ published: 0, stopped: null, mailed: 0 });
});
