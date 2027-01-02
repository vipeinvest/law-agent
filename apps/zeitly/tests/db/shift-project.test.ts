import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as handoversApi from '@/app/api/shift-handovers/[id]/route';
import * as offersApi from '@/app/api/shift-offers/[id]/route';
import * as swapApi from '@/app/api/shift-swaps/[id]/route';
import * as swapsApi from '@/app/api/shift-swaps/route';
import { handoverWishes } from '@/lib/handover';
import * as mail from '@/lib/mail';
import { unfilledShifts } from '@/lib/replacement';
import { swapQuestions, swapWishes } from '@/lib/swaps';

/** Work at customers: whoever takes, gives away or exchanges a shift has to know at whose place it is. */
const sent = mail.getLastMails();
let b: Bench;
let boss: string, nina: string, eva: string, tom: string;
const at: Record<string, string> = {};
const DAY = '2027-02-03';
const shift = async (user: string, project: string, start = '17:00', end = '20:00') =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, status) values ($1,$2,$3,$4,$5,0,'field',$6,'published') returning id`, [b.orgId, user, DAY, start, end, at[project]])).rows[0].id;
const post = async (user: string, body: object) => (await b.as(user), b.call(shiftsApi.POST, { body }));
const text = (to: string) => sent.find((m) => m.to === to)?.text ?? '';

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T05:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  eva = await b.addUser('employee', 'Eva Will', {}, nina);
  tom = await b.addUser('employee', 'Tom Tauscht', {}, nina);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
  await b.db.query(`update zt_orgs set settings = settings || '{"shiftHandover":"manager","teamRoster":"all"}' where id = $1`, [b.orgId]);
  for (const name of ['Schule', 'Kanzlei']) at[name] = (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name) values ($1,$2,$3) returning id`, [b.orgId, name.slice(0, 3).toUpperCase(), name])).rows[0].id;
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

it('exchanges the same hours at two customers, and everybody reads which', async () => {
  const [give, take] = [await shift(eva, 'Schule'), await shift(tom, 'Kanzlei')];
  await b.as(eva);
  const { body } = await b.call(swapsApi.GET, { url: `http://x/api/shift-swaps?shift=${give}`, method: 'GET' });
  expect(body.options).toMatchObject([{ id: take, name: 'Tom Tauscht', project: 'Kanzlei' }]);
  expect((await b.call(swapsApi.POST, { body: { give, take } })).status).toBe(200);
  const mailOf = async (u: string) => text((await b.user(u)).email!);
  expect(await mailOf(tom)).toMatch(/Kanzlei[^]*Schule/);
  const [question] = await swapQuestions(b.db, await b.session(tom));
  expect([question.give.project, question.get.project]).toEqual(['Kanzlei', 'Schule']);
  await b.as(tom);
  expect((await b.call(swapApi.POST, { params: { id: question.id }, body: { yes: true } })).body.state).toBe('agreed');
  expect(await mailOf(nina)).toMatch(/Schule[^]*Kanzlei/);
  expect(await mailOf(eva)).toMatch(/Schule[^]*Kanzlei/);
  expect((await swapWishes(b.db, await b.session(nina)))[0].sides.map((x) => x.project)).toEqual(['Schule', 'Kanzlei']);
  await b.db.query(`delete from zt_shift_swaps`);
  await b.db.query(`delete from zt_shifts`);
});

it('names the customer when a shift is given away or somebody is missing', async () => {
  const id = await shift(eva, 'Schule');
  const anna = await b.addUser('employee', 'Anna Neu', {}, nina);
  for (const [user, project] of [[tom, 'Schule'], [anna, 'Kanzlei']] as const)
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, source, created_by, location, project_id) values ($1,$2,'2027-01-14','2027-01-14T16:00:00Z','2027-01-14T19:00:00Z',0,'manual',$2,'field',$3)`, [b.orgId, user, at[project]]);
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) select $1, x, '2027-02-04', '08:00', '10:00', 0, 'office', 'published' from unnest($2::uuid[]) x`, [b.orgId, [tom, anna]]);
  await b.as(eva);
  expect((await b.call(handoversApi.POST, { params: { id } })).status).toBe(200);
  expect(text((await b.user(nina)).email!)).toContain('Schule');
  expect(await handoverWishes(b.db, await b.session(nina))).toMatchObject([{ id, project: 'Schule' }]);
  await b.as(eva);
  await b.call(handoversApi.DELETE, { params: { id }, method: 'DELETE' });
  expect(text((await b.user(nina)).email!)).toMatch(/behält[^]*Schule/);
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,'sick','approved')`, [b.orgId, eva, DAY]);
  expect(await unfilledShifts(b.db, await b.session(nina))).toMatchObject([{ id, project: 'Schule' }]);
  const found = (await post(nina, { action: 'candidates', id })).body;
  // somebody who has worked for this customer before comes first
  expect(found.candidates.filter((c: { name: string }) => !/Leitung/.test(c.name)).map((c: { name: string; knowsPlace: boolean }) => [c.name, c.knowsPlace])).toEqual([['Tom Tauscht', true], ['Anna Neu', false]]);
  expect(found.shift).toMatchObject({ location: 'field', project: 'Schule' });
  expect((await post(nina, { action: 'ask', id, userIds: [tom], seen: found.seen })).status).toBe(200);
  const offer = (await b.db.query<{ id: string }>(`select id from zt_shift_offers`)).rows[0].id;
  await b.as(tom);
  expect((await b.call(offersApi.POST, { params: { id: offer }, body: { yes: true } })).body.accepted).toBe(true);
  expect(text((await b.user(nina)).email!)).toMatch(/übernimmt[^]*Schule/);
  expect(boss).toBeTruthy();
});
