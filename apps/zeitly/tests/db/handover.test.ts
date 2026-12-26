import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as orgApi from '@/app/api/admin/org/route';
import * as offersApi from '@/app/api/shift-offers/[id]/route';
import * as handoversApi from '@/app/api/shift-handovers/[id]/route';
import * as exportApi from '@/app/api/me/export/route';
import { handovers, handoverWishes } from '@/lib/handover';
import { listPublishedShifts } from '@/lib/repo-v2';
import { answerOffer } from '@/lib/replacement';
import { runHousekeeping } from '@/lib/maintenance';

/** Somebody would like to give away a shift of their own. */
let b: Bench;
let boss: string, nina: string, max: string, eva: string, tom: string, ute: string;
const WED = '2027-02-03';

const shift = async (user: string, date = WED, start = '08:00', end = '16:00', status = 'published') =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,$3,$4,$5,30,'office',$6) returning id`, [b.orgId, user, date, start, end, status])).rows[0].id;
const off = (user: string, date: string) => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,'sick','approved')`, [b.orgId, user, date]);
const mode = (shiftHandover: string) => b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ shiftHandover })]);
const give = async (user: string, id: string) => (await b.as(user), b.call(handoversApi.POST, { params: { id } }));
const keep = async (user: string, id: string) => (await b.as(user), b.call(handoversApi.DELETE, { params: { id }, method: 'DELETE' }));
const post = async (user: string, body: object) => (await b.as(user), b.call(shiftsApi.POST, { body }));
const wishes = async (user: string) => handoverWishes(b.db, await b.session(user));
const view = async (user: string, id: string) => (await handovers(b.db, await b.org(), await b.user(user), await listPublishedShifts(b.db, b.orgId, '2027-01-25', '2027-03-31', user)))[id];
const mails = async (template: string) => (await b.db.query<{ to_email: string }>(`select to_email from zt_mail_log where template = $1 order by to_email`, [template])).rows.map((r) => r.to_email);
const email = async (u: string) => (await b.user(u)).email!;
const offers = async () => (await b.db.query<{ id: string; user_id: string; status: string }>(`select id, user_id, status from zt_shift_offers order by created_at`)).rows;
const states = async () => (await b.db.query<{ status: string }>(`select status from zt_shift_handovers order by created_at`)).rows.map((r) => r.status);
const owner = async (id: string) => (await b.db.query<{ user_id: string }>(`select user_id from zt_shifts where id = $1`, [id])).rows[0].user_id;
const answer = async (u: string, yes: boolean) => {
  const mine = (await offers()).filter((o) => o.user_id === u).at(-1)!;
  await b.as(u);
  return b.call(offersApi.POST, { params: { id: mine.id }, body: { yes } });
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-01T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  max = await b.addUser('manager', 'Max Leitung');
  eva = await b.addUser('employee', 'Eva Gibt', {}, nina);
  tom = await b.addUser('employee', 'Tom Frei', {}, nina);
  ute = await b.addUser('employee', 'Ute Frei', {}, nina);
  await b.addUser('employee', 'Fritz Fremd', {}, max);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  vi.setSystemTime('2027-02-01T05:00:00Z');
  for (const t of ['zt_shift_handovers', 'zt_shift_offers', 'zt_shifts', 'zt_absences', 'zt_periods', 'zt_mail_log', 'zt_audit_log']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.db.query(`delete from zt_rate_limits`);
  await mode('manager');
});

describe('the wish to give a shift away', () => {
  it('goes to whoever plans, and the shift stays where it is', async () => {
    const id = await shift(eva);
    expect((await view(eva, id)).state).toBe('can');
    expect((await give(eva, id)).body).toEqual({ asked: 0, told: true });
    expect(await owner(id)).toBe(eva);
    expect(await mails('shift_handover')).toEqual([await email(nina)]);
    expect(await view(eva, id)).toEqual({ state: 'open', asked: 0, declined: 0, team: false });
    expect(await wishes(nina)).toMatchObject([{ id, person: 'Eva Gibt', start: '08:00', own: false }]);
    expect(await wishes(max)).toEqual([]);
    // twice changes nothing
    await give(eva, id);
    expect(await states()).toEqual(['open']);
    expect(await mails('shift_handover')).toHaveLength(1);
    const found = await post(nina, { action: 'candidates', id });
    expect(found.body.shift).toMatchObject({ person: 'Eva Gibt', wish: true, away: null });
  });

  it('is over once somebody else has the shift', async () => {
    const id = await shift(eva);
    await give(eva, id);
    const { seen } = (await post(nina, { action: 'candidates', id })).body;
    expect((await post(nina, { action: 'assign', id, seen, userId: tom })).status).toBe(200);
    expect(await states()).toEqual(['done']);
    expect(await wishes(nina)).toEqual([]);
    expect(await mails('roster_published')).toEqual([await email(eva), await email(tom)].sort());
  });

  it('can be taken back, and made again', async () => {
    const id = await shift(eva);
    await give(eva, id);
    expect((await keep(eva, id)).body).toEqual({ kept: true });
    expect((await keep(eva, id)).body).toEqual({ kept: false });
    expect(await wishes(nina)).toEqual([]);
    // whoever plans was asked to act, so they hear that it is settled
    expect(await mails('shift_handover')).toEqual([await email(nina), await email(nina)]);
    expect((await give(eva, id)).status).toBe(200);
    expect(await states()).toEqual(['withdrawn', 'open']);
  });

  it('taken back while whoever plans still looks at it: the shift is not given away', async () => {
    const id = await shift(eva);
    await give(eva, id);
    const { seen } = (await post(nina, { action: 'candidates', id })).body;
    await keep(eva, id);
    expect((await post(nina, { action: 'assign', id, seen, userId: tom })).status).toBe(409);
    expect((await post(nina, { action: 'ask', id, seen, userIds: [tom] })).status).toBe(409);
    expect(await owner(id)).toBe(eva);
  });

  it('taking it back ends what was asked since, not what whoever plans had asked before', async () => {
    const id = await shift(eva);
    const ask = async (who: string) => post(nina, { action: 'ask', id, seen: (await post(nina, { action: 'candidates', id })).body.seen, userIds: [who] });
    expect((await ask(tom)).body.asked).toEqual(['Tom Frei']);
    vi.setSystemTime('2027-02-01T05:10:00Z');
    await b.db.query(`update zt_shift_offers set created_at = created_at - interval '1 minute'`);
    await give(eva, id);
    expect((await ask(ute)).body.asked).toEqual(['Ute Frei']);
    await keep(eva, id);
    expect((await offers()).map((o) => [o.user_id, o.status])).toEqual([[tom, 'open'], [ute, 'withdrawn']]);
  });

  it('can be refused, which the person hears; the same shift is not asked for again', async () => {
    const id = await shift(eva);
    await give(eva, id);
    const [{ seen }] = await wishes(nina);
    expect((await post(max, { action: 'handover_decline', id, seen })).status).toBeGreaterThanOrEqual(400);
    expect(await states()).toEqual(['open']);
    expect((await post(nina, { action: 'handover_decline', id, seen })).body).toEqual({ name: 'Eva Gibt', told: true });
    expect((await post(nina, { action: 'handover_decline', id, seen })).status).toBe(409);
    expect(await mails('shift_handover_answer')).toEqual([await email(eva)]);
    expect((await view(eva, id)).state).toBe('declined');
    expect((await give(eva, id)).status).toBe(409);
    // another time of day is another shift
    await b.db.query(`update zt_shifts set start_time = '09:00' where id = $1`, [id]);
    expect((await view(eva, id)).state).toBe('can');
    expect((await give(eva, id)).status).toBe(200);
  });

  it('is void when the shift changes', async () => {
    const id = await shift(eva);
    await give(eva, id);
    await b.db.query(`update zt_shifts set end_time = '18:00' where id = $1`, [id]);
    expect(await wishes(nina)).toEqual([]);
    expect((await view(eva, id)).state).toBe('can');
    expect((await give(eva, id)).status).toBe(200);
    expect(await states()).toEqual(['withdrawn', 'open']);
  });

  it('stays when only the note changes, also before that is published', async () => {
    const id = await shift(eva);
    await give(eva, id);
    const saved = await post(nina, { action: 'upsert', shift: { id, userId: eva, date: WED, start: '08:00', end: '16:00', breakMinutes: 30, note: 'Schlüssel mitnehmen' } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(await wishes(nina)).toHaveLength(1);
    expect((await view(eva, id)).state).toBe('open');
    expect((await post(nina, { action: 'publish', monday: '2027-02-01', force: true })).status).toBe(200);
    expect((await view(eva, id)).state).toBe('open');
    expect((await keep(eva, id)).body).toEqual({ kept: true });
  });

  it('moved to somebody else in the planner: it is over for good, also when the shift comes back', async () => {
    await mode('team');
    const id = await shift(eva);
    await give(eva, id);
    const move = async (to: string) => {
      expect((await post(nina, { action: 'upsert', shift: { id, userId: to, date: WED, start: '08:00', end: '16:00', breakMinutes: 30 } })).status).toBe(200);
      expect((await post(nina, { action: 'publish', monday: '2027-02-01', force: true })).status).toBe(200);
    };
    await move(tom);
    expect(await states()).toEqual(['done']);
    await move(eva);
    expect((await view(eva, id)).state).toBe('can');
    expect((await answer(ute, true)).status).toBe(409);
    expect(await owner(id)).toBe(eva);
  });

  it('is not offered in a month that is closed', async () => {
    const id = await shift(eva);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2027,2,'submitted')`, [b.orgId, eva]);
    expect(await view(eva, id)).toBeUndefined();
    expect((await give(eva, id)).status).toBe(409);
  });

  it('reaches whoever stands in for the manager', async () => {
    const id = await shift(eva);
    await b.db.query(`insert into zt_deputies (id, org_id, user_id, deputy_id, date_from, date_to) values (gen_random_uuid(),$1,$2,$3,'2027-02-01','2027-02-01')`, [b.orgId, nina, max]);
    await give(eva, id);
    expect(await mails('shift_handover')).toEqual([await email(max), await email(nina)].sort());
    const [{ seen }] = await wishes(max);
    expect((await post(max, { action: 'handover_decline', id, seen })).status).toBe(200);
    await b.db.query(`delete from zt_deputies`);
  });

  it('is only possible for own shifts that are known and still to come', async () => {
    const theirs = await shift(tom);
    const draft = await shift(eva, '2027-02-04', '08:00', '16:00', 'draft');
    const begun = await shift(eva, '2027-02-01', '05:00', '13:00');
    const sick = await shift(eva, '2027-02-05');
    await off(eva, '2027-02-05');
    expect((await give(eva, theirs)).status).toBe(404);
    for (const id of [draft, begun, sick]) {
      expect((await give(eva, id)).status, id).toBe(409);
      expect(await view(eva, id)).toBeUndefined();
    }
    expect((await give(eva, 'x')).status).toBe(404);
    expect(await states()).toEqual([]);
    expect(await mails('shift_handover')).toEqual([]);
  });

  it('is not there when the company does not want it', async () => {
    await b.as(boss);
    expect((await b.call(orgApi.PATCH, { method: 'PATCH', body: { shiftHandover: 'off' } })).status).toBe(200);
    const id = await shift(eva);
    expect(await view(eva, id)).toBeUndefined();
    expect((await give(eva, id)).status).toBe(403);
  });

  it('cannot be sent without end', async () => {
    const id = await shift(eva);
    for (let i = 0; i < 5; i++) {
      expect((await give(eva, id)).status).toBe(200);
      await keep(eva, id);
    }
    expect((await give(eva, id)).status).toBe(429);
    expect((await give(eva, await shift(eva, '2027-02-04'))).status).toBe(200);
  });
});

describe('asking colleagues at once', () => {
  beforeEach(() => mode('team'));

  it('only those nothing speaks against, of the same team; the first who agrees has it', async () => {
    const id = await shift(eva);
    expect((await give(eva, id)).body).toEqual({ asked: 2, told: true });
    expect((await offers()).map((o) => o.user_id).sort()).toEqual([tom, ute].sort());
    expect(await view(eva, id)).toEqual({ state: 'open', asked: 2, declined: 0, team: true });
    await answer(ute, false);
    expect(await view(eva, id)).toEqual({ state: 'open', asked: 2, declined: 1, team: true });
    expect((await answer(tom, true)).body).toEqual({ accepted: true });
    expect(await owner(id)).toBe(tom);
    expect(await states()).toEqual(['done']);
    // whoever plans hears it, not the one who gave it away: they get their new plan
    expect(await mails('shift_offer_answer')).toEqual([await email(nina)]);
    expect(await mails('roster_published')).toEqual([await email(eva), await email(tom)].sort());
  });

  it('nobody whose week would go beyond the contract, also when they answer later', async () => {
    const id = await shift(eva);
    for (const d of ['2027-02-01', '2027-02-02', '2027-02-04', '2027-02-05']) await shift(tom, d, '09:00', '19:00');
    expect((await give(eva, id)).body.asked).toBe(1);
    expect((await offers()).map((o) => o.user_id)).toEqual([ute]);
    for (const d of ['2027-02-01', '2027-02-02', '2027-02-04', '2027-02-05']) await shift(ute, d, '09:00', '19:00');
    expect((await answer(ute, true)).status).toBe(409);
    expect(await owner(id)).toBe(eva);
  });

  it('nobody with a day off in that week, and public holidays count as worked', async () => {
    const saturday = await shift(eva, '2027-02-06');
    await off(tom, '2027-02-02');
    await give(eva, saturday);
    expect((await offers()).map((o) => o.user_id)).toEqual([ute]);
    // Epiphany is on a Wednesday: four days of eight hours and the holiday are a full week
    vi.setSystemTime('2027-01-01T05:00:00Z');
    for (const u of [tom, ute]) for (const d of ['04', '05', '07', '08']) await shift(u, `2027-01-${d}`, '08:00', '16:30');
    expect((await give(eva, await shift(eva, '2027-01-09'))).body.asked).toBe(0);
  });

  it('nobody twice who has said no to this shift', async () => {
    const id = await shift(eva);
    await give(eva, id);
    await answer(tom, false);
    await keep(eva, id);
    expect((await give(eva, id)).body.asked).toBe(1);
    expect((await mails('shift_offer')).filter((m) => m.includes('@'))).toHaveLength(3);
    expect(await view(eva, id)).toMatchObject({ asked: 2, declined: 1 });
  });

  it('ends when the company switches it off', async () => {
    const id = await shift(eva);
    const set = async (shiftHandover: string) => (await b.as(boss), expect((await b.call(orgApi.PATCH, { method: 'PATCH', body: { shiftHandover } })).status).toBe(200));
    await give(eva, id);
    await set('manager');
    expect((await answer(tom, true)).status).toBe(409);
    expect(await states()).toEqual(['open']);
    await set('off');
    expect(await states()).toEqual(['withdrawn']);
    expect(await owner(id)).toBe(eva);
  });

  it('whoever plans can ask the same person themselves and stands behind it', async () => {
    const id = await shift(eva);
    await give(eva, id);
    for (const d of ['2027-02-01', '2027-02-02', '2027-02-04', '2027-02-05']) await shift(tom, d, '09:00', '19:00');
    expect((await answer(tom, true)).status).toBe(409);
    const found = (await post(nina, { action: 'candidates', id })).body;
    expect(found.candidates.find((c: { userId: string }) => c.userId === tom)).toMatchObject({ offer: 'open', fromWish: true });
    expect((await post(nina, { action: 'ask', id, seen: found.seen, userIds: [tom] })).body).toEqual({ asked: ['Tom Frei'], left: [] });
    expect((await mails('shift_offer')).filter((m) => m.includes('@'))).toHaveLength(2);
    expect((await answer(tom, true)).status).toBe(200);
    expect(await owner(id)).toBe(tom);
  });

  it('without a manager only employees without one', async () => {
    await b.db.query(`update zt_users set manager_id = null where id = any($1::uuid[])`, [[eva, tom]]);
    const id = await shift(eva);
    await give(eva, id);
    expect((await offers()).map((o) => o.user_id)).toEqual([tom]);
    // a manager without one asks nobody by themselves
    await give(nina, await shift(nina));
    expect(await offers()).toHaveLength(1);
    await b.db.query(`update zt_users set manager_id = $2 where id = any($1::uuid[])`, [[eva, tom], nina]);
  });

  it('a manager who asks for a shift of their own hears the answer, beyond contract hours too', async () => {
    const id = await shift(nina);
    for (const d of ['2027-02-01', '2027-02-02', '2027-02-04', '2027-02-05']) await shift(tom, d, '09:00', '19:00');
    const { seen } = (await post(nina, { action: 'candidates', id })).body;
    await post(nina, { action: 'ask', id, seen, userIds: [tom, ute] });
    await answer(ute, false);
    expect((await answer(tom, true)).status).toBe(200);
    expect(await mails('shift_offer_answer')).toEqual([await email(nina)]);
  });

  it('not somebody who is away or of another department', async () => {
    const id = await shift(eva);
    await off(tom, WED);
    const dep = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1, 'Lager') returning id`, [b.orgId])).rows[0].id;
    await b.db.query(`update zt_users set department_id = $2 where id = $1`, [ute, dep]);
    expect((await give(eva, id)).body).toEqual({ asked: 0, told: true });
    await b.db.query(`update zt_users set department_id = null where id = $1`, [ute]);
  });

  it('when all say no whoever plans hears it, and keeping or refusing ends the questions', async () => {
    const id = await shift(eva);
    await give(eva, id);
    await answer(tom, false);
    await answer(ute, false);
    expect(await mails('shift_offer_answer')).toEqual([await email(nina)]);
    const other = await shift(eva, '2027-02-04');
    await give(eva, other);
    await keep(eva, other);
    expect((await offers()).slice(-2).map((o) => o.status)).toEqual(['withdrawn', 'withdrawn']);
    expect((await answer(tom, true)).status).toBe(409);
    expect(await owner(other)).toBe(eva);
  });

  it('two answers at the same moment: one has it', async () => {
    const id = await shift(eva);
    await give(eva, id);
    const [t, u] = [await b.session(tom), await b.session(ute)];
    const of = async (who: string) => (await offers()).find((o) => o.user_id === who)!.id;
    const [x, y] = [await of(tom), await of(ute)];
    const done = await Promise.allSettled([answerOffer(b.db, t, { id: tom, email: null, ip: null }, x, true), answerOffer(b.db, u, { id: ute, email: null, ip: null }, y, true)]);
    expect(done.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect([tom, ute]).toContain(await owner(id));
  });
});

it('is in the own export and is deleted in time', async () => {
  const id = await shift(eva);
  await give(eva, id);
  await b.as(eva);
  const own = await b.call(exportApi.GET, { method: 'GET', url: '/?format=json' });
  expect(JSON.stringify(own.body)).toContain('shift_handovers');
  vi.setSystemTime('2027-06-01T05:00:00Z');
  await b.db.query(`update zt_shift_handovers set created_at = now() - interval '100 days', offered = offered || '{"date":"2020-01-01"}'`);
  await runHousekeeping(b.db);
  expect(await states()).toEqual([]);
});
