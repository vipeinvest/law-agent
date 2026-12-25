import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as offersApi from '@/app/api/shift-offers/[id]/route';
import { runRetention } from '@/lib/maintenance';
import { offersFor, openShifts, unfilledShifts } from '@/lib/replacement';
import { weekPlan } from '@/lib/roster';

/** Shifts are planned before it is clear who does them; whoever is asked and agrees first has the shift. */
let b: Bench;
let boss: string, nina: string, otto: string, eva: string, tom: string, far: string;
let bar: string, kitchen: string;
const MON = '2027-02-01';
const TUE = '2027-02-02';
const SUN = '2027-02-07';

const post = async (by: string, body: Record<string, unknown>) => {
  await b.as(by);
  return b.call(shiftsApi.POST, { body });
};
const plan = async (by: string, more: Record<string, unknown> = {}) => post(by, { action: 'open', shift: { date: TUE, start: '10:00', end: '16:00', breakMinutes: 30, location: 'office', ...more } });
const list = async (by: string) => openShifts(b.db, await b.session(by), MON, SUN);
const seen = async (by: string, id: string) => (await post(by, { action: 'candidates', id })).body.seen as string;
const row = async (id: string) => (await b.db.query<Record<string, unknown>>(`select user_id, status, published, department_id, deleted_at is not null as gone from zt_shifts where id = $1`, [id])).rows[0];
const offers = async () => (await b.db.query<{ id: string; user_id: string; status: string }>(`select id, user_id, status from zt_shift_offers order by created_at`)).rows;
const answer = async (u: string, yes: boolean) => {
  const mine = (await offers()).filter((o) => o.user_id === u).at(-1)!;
  await b.as(u);
  return b.call(offersApi.POST, { params: { id: mine.id }, body: { yes } });
};
const mails = async () => (await b.db.query<{ to_email: string; subject: string }>(`select to_email, subject from zt_mail_log order by to_email, subject`)).rows.map((m) => m.subject);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-01T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  otto = await b.addUser('manager', 'Otto Andere');
  eva = await b.addUser('employee', 'Eva Frei', {}, nina);
  tom = await b.addUser('employee', 'Tom Voll', {}, nina);
  far = await b.addUser('employee', 'Fritz Fremd', {}, otto);
  const dep = async (name: string) => (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1, $2) returning id`, [b.orgId, name])).rows[0].id;
  [bar, kitchen] = [await dep('Bar'), await dep('Küche')];
  await b.db.query(`update zt_users set department_id = $1 where id = any($2::uuid[])`, [bar, [eva, tom]]);
  await b.db.query(`update zt_users set department_id = $1 where id = $2`, [kitchen, far]);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shift_offers', 'zt_shifts', 'zt_mail_log', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
});

describe('open shifts', () => {
  it('as many as are needed, seen by whoever plans the department', async () => {
    expect((await plan(nina, { departmentId: bar, count: 2, note: 'Ball' })).body).toEqual({ count: 2 });
    expect(await list(nina)).toEqual([0, 1].map(() => expect.objectContaining({ date: TUE, start: '10:00', end: '16:00', departmentId: bar, note: 'Ball', asked: 0, declined: 0 })));
    expect([(await list(boss)).length, (await list(otto)).length, (await list(eva)).length]).toEqual([2, 0, 0]);
    // without a department everybody who plans sees it
    await plan(nina);
    expect((await list(otto)).length).toBe(1);
    // for the plan of the week, its check and its publication it is not a shift of anybody
    await b.as(nina);
    expect((await weekPlan(b.db, await b.session(nina), MON)).shifts).toEqual([]);
    expect((await post(nina, { action: 'check', monday: MON })).body.checks).toEqual([]);
    expect((await post(nina, { action: 'publish', monday: MON })).body).toMatchObject({ published: 0, stopped: false });
    expect((await list(boss)).length).toBe(3);
  });

  it('is changed and taken out by whoever plans it, and refuses what cannot be worked', async () => {
    await plan(nina, { departmentId: bar });
    const [x] = await list(nina);
    const shift = { id: x.id, date: TUE, start: '11:00', end: '16:00', breakMinutes: 0, location: 'office', departmentId: kitchen };
    expect((await post(otto, { action: 'open', shift })).status).toBe(404);
    expect((await post(eva, { action: 'open', shift })).status).toBe(401);
    expect((await post(nina, { action: 'open', shift: { ...shift, end: '11:00' } })).status).toBe(400);
    expect((await post(nina, { action: 'open', shift: { ...shift, start: '06:00', end: '19:00' } })).status).toBe(400);
    expect((await post(nina, { action: 'open', shift: { ...shift, departmentId: boss } })).status).toBe(400);
    expect((await post(nina, { action: 'open', shift })).status).toBe(200);
    expect((await list(nina))[0]).toMatchObject({ id: x.id, start: '11:00', breakMinutes: 0, departmentId: kitchen });
    // the ways for shifts of people do not reach it
    expect((await post(nina, { action: 'upsert', shift: { ...shift, userId: eva } })).status).toBe(404);
    await post(nina, { action: 'delete', id: x.id });
    expect((await row(x.id)).gone).toBe(false);
    expect((await post(otto, { action: 'open_delete', id: x.id })).status).toBe(200); // his kitchen by now
    expect((await row(x.id)).gone).toBe(true);
    expect((await post(nina, { action: 'open_delete', id: x.id })).status).toBe(404);
    expect((await b.db.query(`select action from zt_audit_log order by at, id`)).rows.map((r) => (r as { action: string }).action).sort()).toEqual(['shift.open_create', 'shift.open_delete', 'shift.open_update']);
  });

  it('is given to somebody and stays a draft until the week is published', async () => {
    await plan(nina, { departmentId: bar });
    const [x] = await list(nina);
    const found = (await post(nina, { action: 'candidates', id: x.id })).body;
    expect(found.shift).toMatchObject({ person: null, away: null, known: false, problems: [] });
    expect(found.candidates.map((c: { name: string; fit: string }) => [c.name, c.fit])).toEqual([['Eva Frei', 'ok'], ['Tom Voll', 'ok'], ['Nina Leitung', 'ok']]);
    // an admin plans for everybody and sees who is from another department
    expect((await post(boss, { action: 'candidates', id: x.id })).body.candidates.find((c: { name: string }) => c.name === 'Fritz Fremd').otherDepartment).toBe('Küche');
    const given = await post(nina, { action: 'assign', id: x.id, userId: eva, seen: found.seen });
    expect(given.body).toEqual({ name: 'Eva Frei', told: false, notSent: [], noAddress: [] });
    expect(await row(x.id)).toEqual({ user_id: eva, status: 'draft', published: null, department_id: null, gone: false });
    expect(await list(boss)).toEqual([]);
    // somebody else with the old list on the screen comes too late
    expect((await post(boss, { action: 'assign', id: x.id, userId: tom, seen: found.seen })).status).toBe(409);
    expect((await post(nina, { action: 'publish', monday: MON })).body.published).toBe(1);
  });

  it('whoever agrees first has it at once, and everybody hears about it', async () => {
    await plan(nina, { departmentId: bar });
    const [x] = await list(nina);
    const asked = await post(nina, { action: 'ask', id: x.id, userIds: [eva, tom], seen: await seen(nina, x.id) });
    expect(asked.body).toEqual({ asked: ['Eva Frei', 'Tom Voll'], left: [] });
    expect(await mails()).toEqual([1, 2].map(() => 'Kannst du diese Schicht übernehmen? Di, 2.2. 10:00–16:00'));
    expect((await offersFor(b.db, await b.session(eva))).map((o) => [o.date, o.start, o.state])).toEqual([[TUE, '10:00', 'open']]);
    expect((await list(nina))[0]).toMatchObject({ asked: 2, declined: 0 });
    expect((await answer(tom, false)).status).toBe(200);
    expect((await unfilledShifts(b.db, await b.session(nina)))[0]).toMatchObject({ id: x.id, person: null, away: null, asked: 2, declined: 1 });
    expect((await answer(eva, true)).body).toEqual({ accepted: true });
    expect(await row(x.id)).toMatchObject({ user_id: eva, status: 'published' });
    expect(await unfilledShifts(b.db, await b.session(nina))).toEqual([]);
    expect(await mails()).toContain('Eva Frei springt ein: Di, 2.2.');
  });

  it('two who agree at the same moment: one has it, the other hears that it is gone', async () => {
    await plan(nina, { departmentId: bar });
    const [x] = await list(nina);
    await post(nina, { action: 'ask', id: x.id, userIds: [eva, tom], seen: await seen(nina, x.id) });
    const { answerOffer } = await import('@/lib/replacement');
    const open = await offers();
    const [se, st] = [await b.session(eva), await b.session(tom)];
    const actor = { id: null, email: 'x', ip: null };
    const both = await Promise.allSettled([[se, eva], [st, tom]].map(([s, u]) => answerOffer(b.db, s as typeof se, actor, open.find((o) => o.user_id === u)!.id, true)));
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ status: 409, details: { gone: true } });
    const winner = both[0].status === 'fulfilled' ? eva : tom;
    expect((await row(x.id)).user_id).toBe(winner);
    expect((await offers()).map((o) => o.status).sort()).toEqual(['accepted', 'withdrawn']);
  });

  it('a change ends the questions, a new department does not', async () => {
    await plan(nina, { departmentId: bar });
    const [x] = await list(nina);
    await post(nina, { action: 'ask', id: x.id, userIds: [eva], seen: await seen(nina, x.id) });
    const same = { id: x.id, date: TUE, start: '10:00', end: '16:00', breakMinutes: 30, location: 'office' };
    await post(nina, { action: 'open', shift: { ...same, departmentId: kitchen } });
    expect((await offers()).map((o) => o.status)).toEqual(['open']);
    await post(nina, { action: 'open', shift: { ...same, end: '17:00' } });
    expect((await offers()).map((o) => o.status)).toEqual(['withdrawn']);
    expect((await answer(eva, true)).status).toBe(409);
  });

  it('goes with the yearly deletion like every old shift', async () => {
    await b.db.query(`insert into zt_shifts (org_id, date, start_time, end_time) values ($1, '2015-03-02', '08:00', '12:00')`, [b.orgId]);
    await plan(nina);
    await runRetention(b.db, b.orgId, { id: boss, email: 'x', ip: null });
    expect((await b.db.query(`select date::text as date from zt_shifts`)).rows).toEqual([{ date: TUE }]);
  });
});
