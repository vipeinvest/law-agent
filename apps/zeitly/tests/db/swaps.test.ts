import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as orgApi from '@/app/api/admin/org/route';
import * as placesApi from '@/app/api/admin/places/route';
import * as usersApi from '@/app/api/admin/users/route';
import * as mail from '@/lib/mail';
import * as swapsApi from '@/app/api/shift-swaps/route';
import * as swapApi from '@/app/api/shift-swaps/[id]/route';
import * as handoversApi from '@/app/api/shift-handovers/[id]/route';
import * as exportApi from '@/app/api/me/export/route';
import { runHousekeeping } from '@/lib/maintenance';
import { listPublishedShifts } from '@/lib/repo-v2';
import { swapQuestions, swapsOn, swapWishes, type SwapOption } from '@/lib/swaps';

/** Two colleagues exchange shifts. */
const lastMails = mail.getLastMails();
const VERSION = `jsonb_build_object('userId', user_id, 'date', date::text, 'start', start_time, 'end', end_time, 'breakMinutes', break_minutes, 'location', location, 'projectId', project_id, 'note', note)`;
let b: Bench;
let boss: string, nina: string, max: string, eva: string, tom: string, ute: string, fritz: string;
const [TUE, WED, THU] = ['2027-02-02', '2027-02-03', '2027-02-04'];
const NEXT = '2027-02-10';

const shift = async (user: string, date = WED, start = '08:00', end = '16:00', status = 'published') =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,$3,$4,$5,30,'office',$6) returning id`, [b.orgId, user, date, start, end, status])).rows[0].id;
const off = (user: string, date: string, type = 'sick') => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,$4,'approved')`, [b.orgId, user, date, type]);
const settings = (x: object) => b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify(x)]);
const options = async (user: string, id: string) => (await b.as(user), b.call(swapsApi.GET, { url: `http://x/api/shift-swaps?shift=${id}`, method: 'GET' }));
const offered = async (user: string, id: string) => ((await options(user, id)).body.options as SwapOption[]).map((o) => o.id);
const ask = async (user: string, give: string, take: string) => (await b.as(user), b.call(swapsApi.POST, { body: { give, take } }));
const rows = async () => (await b.db.query<{ id: string; status: string }>(`select id, status from zt_shift_swaps order by created_at`)).rows;
const last = async () => (await rows()).at(-1)!;
const answer = async (user: string, yes: boolean, id?: string) => {
  const swap = id ?? (await last()).id;
  await b.as(user);
  return b.call(swapApi.POST, { params: { id: swap }, body: { yes } });
};
const end = async (user: string, id?: string) => {
  const swap = id ?? (await last()).id;
  await b.as(user);
  return b.call(swapApi.DELETE, { params: { id: swap }, method: 'DELETE' });
};
const post = async (user: string, body: object) => (await b.as(user), b.call(shiftsApi.POST, { body }));
const decide = async (user: string, yes: boolean) => post(user, { action: 'swap_decide', id: (await last()).id, yes });
const owner = async (id: string) => (await b.db.query<{ user_id: string }>(`select user_id from zt_shifts where id = $1`, [id])).rows[0].user_id;
const mails = async (template: string) => (await b.db.query<{ to_email: string }>(`select to_email from zt_mail_log where template = $1 order by to_email`, [template])).rows.map((r) => r.to_email);
const email = async (u: string) => (await b.user(u)).email!;
const lines = async (user: string, id: string) => (await swapsOn(b.db, await b.org(), await b.user(user), await listPublishedShifts(b.db, b.orgId, '2027-01-25', '2027-03-31', user)))[id];
const questions = async (user: string, opened?: string) => swapQuestions(b.db, await b.session(user), opened);
const wishes = async (user: string) => swapWishes(b.db, await b.session(user));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T05:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  max = await b.addUser('manager', 'Max Leitung');
  eva = await b.addUser('employee', 'Eva Will', {}, nina);
  tom = await b.addUser('employee', 'Tom Tauscht', {}, nina);
  ute = await b.addUser('employee', 'Ute Auch', {}, nina);
  fritz = await b.addUser('employee', 'Fritz Fremd', {}, max);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  vi.setSystemTime('2027-02-01T05:00:00Z');
  for (const t of ['zt_shift_swaps', 'zt_shift_handovers', 'zt_shift_offers', 'zt_shifts', 'zt_absences', 'zt_periods', 'zt_mail_log', 'zt_audit_log', 'zt_qualifications']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.db.query(`delete from zt_rate_limits`);
  await settings({ shiftHandover: 'manager', teamRoster: 'all' });
});

describe('what can be exchanged', () => {
  it('are published shifts of colleagues of the same manager that both could take', async () => {
    const own = await shift(eva);
    const thu = await shift(tom, THU);
    await shift(ute, NEXT);
    await shift(tom, NEXT, '08:00', '16:00', 'draft');
    await shift(fritz, THU);
    await shift(tom, '2027-02-18'); // more than two weeks away
    const got = await options(eva, own);
    expect(got.body.options.map((o: SwapOption) => [o.name, o.date])).toEqual([['Tom Tauscht', THU], ['Ute Auch', NEXT]]);
    // nothing beyond what the plan of the team shows
    expect(Object.keys(got.body.options[0]).sort()).toEqual(['date', 'end', 'id', 'location', 'name', 'project', 'start']);
    await off(tom, WED); // cannot come then
    expect(await offered(eva, own)).not.toContain(thu);
    await off(eva, NEXT, 'vacation');
    expect(await offered(eva, own)).toEqual([]);
    // one on the same day goes away with the exchange, and stands in the way of every other
    const same = await shift(ute, WED, '10:00', '14:00');
    await b.db.query(`delete from zt_absences`);
    expect(await offered(eva, own)).toEqual([same, thu]);
  });

  it('leaves out who works at that time, also the person who asks', async () => {
    const own = await shift(eva);
    const thu = await shift(tom, THU);
    expect(await offered(eva, own)).toEqual([thu]);
    await shift(eva, THU, '15:00', '18:00');
    expect(await offered(eva, own)).toEqual([]);
    await b.db.query(`delete from zt_shifts where user_id = $1 and date = $2`, [eva, THU]);
    await shift(tom, WED, '12:00', '20:00');
    expect(await offered(eva, own)).not.toContain(thu);
  });

  it('needs what the other shift takes', async () => {
    const own = await shift(eva);
    const thu = await shift(tom, THU);
    const q = (await b.db.query<{ id: string }>(`insert into zt_qualifications (org_id, name) values ($1,'Staplerschein') returning id`, [b.orgId])).rows[0].id;
    for (const [id, who] of [[own, tom], [thu, eva]]) {
      await b.db.query(`update zt_shifts set needs = array[$2::uuid] where id = $1`, [id, q]);
      expect(await offered(eva, own)).toEqual([]);
      expect((await ask(eva, own, thu)).status).toBe(409);
      await b.db.query(`insert into zt_user_qualifications (org_id, user_id, qualification_id) values ($1,$2,$3)`, [b.orgId, who, q]);
      expect(await offered(eva, own)).toEqual([thu]);
    }
  });

  it('is nothing where the company does not show the plan or does not want it', async () => {
    const own = await shift(eva);
    const thu = await shift(tom, THU);
    for (const x of [{ teamRoster: 'off' }, { teamRoster: 'all', shiftHandover: 'off' }]) {
      await settings(x);
      expect((await options(eva, own)).status).toBe(403);
      expect((await ask(eva, own, thu)).status).toBe(403);
      expect(await lines(eva, own)).toBeUndefined();
    }
  });

  it('is never the shift of somebody else', async () => {
    const own = await shift(eva);
    const thu = await shift(tom, THU);
    const far = await shift(fritz, THU);
    expect((await options(ute, own)).status).toBe(404);
    expect((await ask(ute, own, thu)).status).toBe(404);
    expect((await ask(eva, own, far)).status).toBe(409);
    expect((await ask(eva, own, own)).status).toBe(409);
    expect(await rows()).toEqual([]);
  });
});

describe('asking', () => {
  it('goes to the colleague, once, and changes nothing yet', async () => {
    const own = await shift(eva);
    const thu = await shift(tom, THU);
    expect(await lines(eva, own)).toEqual([]);
    expect((await ask(eva, own, thu)).body).toEqual({ name: 'Tom Tauscht', told: true });
    expect((await ask(eva, own, thu)).status).toBe(200);
    expect(await rows()).toHaveLength(1);
    expect(await mails('shift_swap')).toEqual([await email(tom)]);
    expect([await owner(own), await owner(thu)]).toEqual([eva, tom]);
    expect(await lines(eva, own)).toMatchObject([{ name: 'Tom Tauscht', state: 'open', get: { date: THU } }]);
    expect(await lines(tom, thu)).toEqual([]);
    expect(await questions(tom)).toMatchObject([{ name: 'Eva Will', state: 'open', give: { date: THU }, get: { date: WED } }]);
    expect(await questions(ute, (await last()).id)).toEqual([]);
    expect(await wishes(nina)).toEqual([]);
  });

  it('is limited, and a no stays a no', async () => {
    const own = await shift(eva);
    const thu = await shift(tom, THU);
    await ask(eva, own, thu);
    expect((await answer(ute, false)).status).toBe(404);
    expect((await answer(tom, false)).body).toEqual({ state: 'declined' });
    expect(await mails('shift_swap_answer')).toEqual([await email(eva)]);
    expect((await ask(eva, own, thu)).body.error).toMatch(/schon abgelehnt/);
    expect((await answer(tom, true)).body).toEqual({ state: 'gone' });
    const others = [];
    for (const [d, from, to] of [[THU, '06:00', '08:00'], [THU, '09:00', '11:00'], [THU, '12:00', '14:00'], [NEXT, '06:00', '08:00'], [NEXT, '09:00', '11:00'], [NEXT, '12:00', '14:00']]) others.push(await shift(ute, d, from, to));
    const got = [];
    for (const id of others) got.push((await ask(eva, own, id)).status);
    expect(got).toEqual([200, 200, 200, 200, 200, 409]);
  });

  it('is refused with the reason when the own rest would be too short', async () => {
    const own = await shift(eva, WED);
    await shift(eva, TUE, '14:00', '22:00');
    const early = await shift(tom, WED, '05:00', '13:00');
    const r = await ask(eva, own, early);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/Ruhezeit/);
  });
});

describe('a yes', () => {
  let own: string, thu: string;
  beforeEach(async () => {
    own = await shift(eva);
    thu = await shift(tom, THU);
  });

  it('goes to whoever plans, and with theirs the shifts change hands', async () => {
    await ask(eva, own, thu);
    expect((await answer(tom, true)).body).toEqual({ state: 'agreed' });
    expect((await answer(tom, true)).body).toEqual({ state: 'agreed' }); // twice is once
    expect(await mails('shift_swap_decide')).toEqual([await email(nina)]);
    expect([await owner(own), await owner(thu)]).toEqual([eva, tom]);
    expect(await lines(tom, thu)).toMatchObject([{ name: 'Eva Will', state: 'agreed', get: { date: WED } }]);
    expect(await wishes(nina)).toMatchObject([{ own: false, sides: [{ person: 'Eva Will', date: WED, hints: [] }, { person: 'Tom Tauscht', date: THU, hints: [] }] }]);
    expect(await wishes(max)).toEqual([]);
    expect((await decide(eva, true)).status).toBe(401);
    expect((await decide(max, true)).status).toBe(404);
    const r = await decide(nina, true);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ names: ['Eva Will', 'Tom Tauscht'], notSent: [] });
    expect([await owner(own), await owner(thu)]).toEqual([tom, eva]);
    expect((await last()).status).toBe('done');
    expect((await b.db.query(`select 1 from zt_shifts where status <> 'published'`)).rows).toEqual([]);
    expect(await mails('roster_published')).toEqual([await email(eva), await email(tom)].sort());
    expect((await decide(nina, true)).status).toBe(409);
    expect((await end(eva)).status).toBe(409);
  });

  it('can be refused, taken back by either, and is void once a shift has changed', async () => {
    await ask(eva, own, thu);
    await answer(tom, true);
    expect((await decide(nina, false)).status).toBe(200);
    expect(await mails('shift_swap_answer')).toEqual([await email(eva), await email(eva), await email(tom)].sort());
    expect((await ask(eva, own, thu)).status).toBe(409);
    const next = await shift(tom, NEXT);
    for (const who of [eva, tom]) {
      expect((await ask(eva, own, next)).status).toBe(200);
      await answer(tom, true);
      expect((await end(ute)).status).toBe(404);
      expect((await end(who)).body).toEqual({ ended: true });
      expect((await decide(nina, true)).status).toBe(409);
    }
    // the person asked says no instead of taking the question back
    await ask(eva, own, next);
    expect((await end(tom)).body).toEqual({ ended: false });
    await answer(tom, true);
    await post(nina, { action: 'upsert', shift: { id: next, userId: tom, date: NEXT, start: '09:00', end: '17:00', breakMinutes: 30, location: 'office' } });
    expect(await wishes(nina)).toEqual([]);
    expect(await lines(eva, own)).toEqual([]);
    expect((await decide(nina, true)).status).toBe(409);
    await post(nina, { action: 'publish', monday: '2027-02-08', force: true });
    expect((await last()).status).toBe('withdrawn');
  });

  it('holds at once where the team decides, unless something needs a look', async () => {
    await settings({ shiftHandover: 'team' });
    await ask(eva, own, thu);
    expect((await answer(tom, true)).body).toEqual({ state: 'done' });
    expect([await owner(own), await owner(thu)]).toEqual([tom, eva]);
    expect(await mails('shift_swap_done')).toEqual([await email(nina)]);
    expect(await questions(tom, (await last()).id)).toMatchObject([{ state: 'done' }]);
    // a wish against it is for whoever plans to weigh
    const next = await shift(tom, NEXT);
    await b.db.query(`insert into zt_availability (org_id, user_id, kind, weekday) values ($1,$2,'no',4)`, [b.orgId, tom]);
    await ask(eva, thu, next);
    expect((await answer(tom, true)).body).toEqual({ state: 'agreed' });
    expect((await wishes(nina))[0].sides[1].hints.join()).toMatch(/kann nicht/);
    await b.db.query(`delete from zt_availability`);
  });

  it('is of no use when somebody cannot any more', async () => {
    await ask(eva, own, thu);
    await off(tom, WED);
    expect((await answer(tom, true)).body).toEqual({ state: 'gone' });
    expect((await last()).status).toBe('withdrawn');
    expect([await owner(own), await owner(thu)]).toEqual([eva, tom]);
    await b.db.query(`delete from zt_absences`);
    await ask(eva, own, thu);
    await answer(tom, true);
    await off(eva, THU);
    const r = await decide(nina, true);
    expect([r.status, r.body.error]).toEqual([409, expect.stringContaining('Eva Will kann die Schicht nicht übernehmen: abwesend')]);
  });

  it('ends the other questions about these shifts', async () => {
    const next = await shift(ute, NEXT);
    await ask(eva, own, thu);
    await ask(eva, own, next);
    const [first] = await rows();
    await b.as(eva);
    await b.call(handoversApi.POST, { params: { id: own }, body: {} });
    await answer(tom, true, first.id);
    await post(nina, { action: 'swap_decide', id: first.id, yes: true });
    expect((await rows()).map((r) => r.status)).toEqual(['done', 'withdrawn']);
    expect((await b.db.query<{ status: string }>(`select status from zt_shift_handovers`)).rows).toEqual([{ status: 'done' }]);
    expect((await answer(ute, true)).body).toEqual({ state: 'gone' });
  });

  it('counts once when two questions are answered at the same time', async () => {
    const next = await shift(ute, NEXT);
    await settings({ shiftHandover: 'team' });
    await ask(eva, own, thu);
    await ask(eva, own, next);
    const ids = (await rows()).map((r) => r.id);
    const [a, c] = [await b.session(tom), await b.session(ute)];
    const { answerSwap } = await import('@/lib/swaps');
    const actor = { id: null, email: 'x', ip: null };
    const got = await Promise.all([answerSwap(b.db, a, actor, ids[0], true), answerSwap(b.db, c, actor, ids[1], true)]);
    expect(got.map((g) => g.state).sort()).toEqual(['done', 'gone']);
    const people = [await owner(own), await owner(thu), await owner(next)];
    expect([[tom, eva, ute], [ute, tom, eva]]).toContainEqual(people);
  });
});

describe('between the question and the end', () => {
  let own: string, thu: string;
  beforeEach(async () => {
    own = await shift(eva);
    thu = await shift(tom, THU);
  });
  const person = async (id: string, body: object) => (await b.as(boss), b.call(usersApi.PATCH, { method: 'PATCH', body: { id, ...body } }));
  const org = async (body: object) => (await b.as(boss), b.call(orgApi.PATCH, { method: 'PATCH', body }));
  const texts = (template: string) => lastMails.filter((m) => m.template === template).map((m) => m.text);

  it('a yes can become a no until it is decided', async () => {
    await ask(eva, own, thu);
    await answer(tom, true);
    expect((await answer(tom, false)).body).toEqual({ state: 'declined' });
    expect((await decide(nina, true)).status).toBe(409);
    expect([await owner(own), await owner(thu)]).toEqual([eva, tom]);
    expect(await mails('shift_swap_answer')).toEqual([await email(eva), await email(eva)]); // the yes, and that it is none
    expect(await mails('shift_swap_decide')).toEqual([await email(nina), await email(nina)]); // also that there is nothing to decide
    const next = await shift(tom, NEXT);
    await settings({ shiftHandover: 'team' });
    await ask(eva, own, next);
    await answer(tom, true);
    expect((await answer(tom, false)).body).toEqual({ state: 'done' });
  });

  it('it ends when the two are no longer in one team, and both hear it once they were agreed', async () => {
    await ask(eva, own, thu);
    await b.db.query(`update zt_users set manager_id = $2 where id = $1`, [eva, max]); // changed by an older version, say
    await settings({ shiftHandover: 'team' });
    expect((await answer(tom, true)).body).toEqual({ state: 'gone' });
    await b.db.query(`update zt_users set manager_id = $2 where id = $1`, [eva, nina]);
    await settings({ shiftHandover: 'manager' });
    await ask(eva, own, thu);
    await answer(tom, true);
    await b.db.query(`delete from zt_mail_log`);
    expect((await person(eva, { managerId: max })).status).toBe(200);
    expect((await last()).status).toBe('withdrawn');
    expect(await mails('shift_swap_answer')).toEqual([await email(eva), await email(tom)].sort());
    await person(eva, { managerId: nina });
    await ask(eva, own, thu);
    await person(tom, { role: 'payroll' });
    expect((await last()).status).toBe('withdrawn');
    await person(tom, { role: 'employee' });
    await ask(eva, own, thu);
    expect((await org({ teamRoster: 'off' })).status).toBe(200);
    expect((await last()).status).toBe('withdrawn');
  });

  it('notes on a shift are for its person, not for the other', async () => {
    await b.db.query(`update zt_shifts set note = 'Notiz ' || date::text`);
    lastMails.length = 0;
    await ask(eva, own, thu);
    expect(texts('shift_swap')).toEqual([expect.stringContaining(`Notiz ${THU}`)]);
    expect(texts('shift_swap')[0]).not.toContain(`Notiz ${WED}`);
    await answer(tom, false);
    expect(texts('shift_swap_answer')[0]).not.toContain(`Notiz ${THU}`);
    await b.as(eva);
    const data = JSON.parse(await (await exportApi.GET(new Request('http://x/api/me/export?format=json') as never, { params: {} } as never)).text());
    expect(JSON.stringify(data.shift_swaps)).toContain(`Notiz ${WED}`);
    expect(JSON.stringify(data.shift_swaps)).not.toContain(`Notiz ${THU}`);
  });

  it('neither of the two is asked to decide, also when they stand in for the manager', async () => {
    await b.db.query(`insert into zt_deputies (id, org_id, user_id, deputy_id, date_from, date_to) values (gen_random_uuid(),$1,$2,$3,'2027-01-01','2027-12-31')`, [b.orgId, nina, max]);
    await b.db.query(`update zt_users set manager_id = $2 where id = $1`, [max, nina]);
    await off(nina, '2027-02-01', 'vacation');
    const his = await shift(max, THU);
    await ask(eva, own, his);
    await answer(max, true);
    expect(await mails('shift_swap_decide')).toEqual([await email(boss), await email(nina)].sort()); // Nina is away, so the owner hears as well
    await b.db.query(`delete from zt_deputies`);
    await b.db.query(`update zt_users set manager_id = null where id = $1`, [max]);
  });

  it('somebody else who had agreed hears that the shift went to another person', async () => {
    const next = await shift(ute, NEXT);
    await ask(eva, own, thu);
    await answer(tom, true);
    await ask(eva, own, next);
    await answer(ute, true);
    const [first, second] = await rows();
    await b.db.query(`delete from zt_mail_log`);
    expect((await post(nina, { action: 'swap_decide', id: first.id, yes: true })).status).toBe(200);
    expect((await rows()).find((r) => r.id === second.id)!.status).toBe('withdrawn');
    expect(await mails('shift_swap_answer')).toEqual([await email(eva), await email(ute)].sort());
  });

  it('questions nobody answered in time do not count', async () => {
    const late = await shift(eva, NEXT);
    for (const [from, to] of [['05:00', '06:00'], ['07:00', '08:00'], ['09:00', '10:00'], ['11:00', '12:00'], ['13:00', '14:00']]) expect((await ask(eva, late, await shift(ute, TUE, from, to))).status).toBe(200);
    expect((await ask(eva, late, thu)).status).toBe(409);
    vi.setSystemTime('2027-02-03T05:00:00Z');
    expect((await ask(eva, late, thu)).status).toBe(200);
    expect((await rows()).map((r) => r.status)).toEqual([...Array(5).fill('withdrawn'), 'open']);
  });

  it('whoever decides sees why it cannot be, and what to look at', async () => {
    await ask(eva, own, thu);
    await answer(tom, true);
    await b.db.query(`insert into zt_availability (org_id, user_id, kind, weekday) values ($1,$2,'no',4)`, [b.orgId, eva]);
    await off(eva, WED);
    const why = 'am Mi, 3.2. selbst abwesend (Krankenstand)';
    expect((await wishes(nina))[0].sides[0].hints).toEqual([why]);
    expect((await decide(nina, true)).body.error).toContain(why);
    await b.db.query(`delete from zt_availability`);
    await b.db.query(`delete from zt_absences`);
    for (const d of ['2027-02-01', TUE, '2027-02-05']) await shift(tom, d, '07:00', '17:30');
    await shift(tom, '2027-02-06', '08:00', '12:00'); // 33.5 h, and what he gets is longer than what he gives
    await b.db.query(`update zt_shifts set start_time = '09:00' where id = $1`, [thu]);
    await b.db.query(`update zt_shift_swaps set take = take || '{"start":"09:00"}'`);
    expect((await wishes(nina))[0].sides[1].hints.join()).toMatch(/kommt in dieser Woche auf .* h, vereinbart sind .* h/);
  });

  it('the same hours are no exchange, and too far away is none either', async () => {
    const same = await shift(tom, WED);
    const far = await shift(tom, '2027-02-24');
    expect(await offered(eva, own)).not.toContain(same);
    for (const id of [same, far]) expect((await ask(eva, own, id)).body.error).toMatch(/Dieser Tausch geht nicht/);
  });

  it('a pair is one exchange, whoever asks', async () => {
    await ask(eva, own, thu);
    expect((await ask(tom, thu, own)).body.error).toMatch(/hat dich schon um diesen Tausch gefragt/);
    await answer(tom, true);
    expect((await ask(tom, thu, own)).status).toBe(200);
    await decide(nina, false);
    expect((await ask(tom, thu, own)).body.error).toMatch(/schon abgelehnt/);
    expect(await rows()).toHaveLength(1);
    // the person asked said no and has changed their mind
    const next = await shift(tom, NEXT);
    await ask(eva, own, next);
    await answer(tom, false);
    expect((await ask(tom, next, own)).status).toBe(200);
  });

  it('a closed month and a day off are named', async () => {
    await off(eva, WED);
    expect((await ask(eva, own, thu)).body.error).toMatch(/schon als abwesend eingetragen/);
    await b.db.query(`delete from zt_absences`);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2027,2,'submitted')`, [b.orgId, eva]);
    expect(await lines(eva, own)).toBeUndefined();
    expect((await ask(eva, own, thu)).body.error).toBe('Der Monat ist schon abgeschlossen.');
  });

  it('what could not be given away does not change hands without a look', async () => {
    await settings({ shiftHandover: 'team' });
    await b.as(eva);
    await b.call(handoversApi.POST, { params: { id: own }, body: {} });
    await b.db.query(`update zt_shift_handovers set status = 'declined'`);
    await ask(eva, own, thu);
    expect((await answer(tom, true)).body).toEqual({ state: 'agreed' });
    expect((await wishes(nina))[0].sides[0].hints.join()).toMatch(/das wurde abgelehnt/);
  });

  it('goes on when a place gets another name', async () => {
    const places = async (list: string[], known: string[], renamed: object[]) => (await b.as(boss), b.call(placesApi.PATCH, { method: 'PATCH', body: { list, standard: 'office', known, renamed } }));
    const base = ['office', 'remote', 'field'];
    expect((await places([...base, 'site:Lager'], base, [])).status).toBe(200);
    await b.db.query(`update zt_shifts set location = 'site:Lager'`);
    await ask(eva, own, thu);
    await answer(tom, true);
    expect((await places([...base, 'site:Lager Nord'], [...base, 'site:Lager'], [{ from: 'site:Lager', to: 'site:Lager Nord' }])).status).toBe(200);
    expect((await wishes(nina))[0].sides[0].location).toBe('site:Lager Nord');
    expect((await decide(nina, true)).status).toBe(200);
    await b.db.query(`update zt_orgs set settings = settings - 'places'`);
  });

  it('a change that nobody has published ends nothing, a shift that has begun does', async () => {
    await ask(eva, own, thu);
    await answer(tom, true);
    vi.setSystemTime('2027-02-02T18:00:00Z');
    const move = (date: string) => post(nina, { action: 'upsert', shift: { id: thu, userId: tom, date, start: '08:00', end: '16:00', breakMinutes: 30, location: 'office' } });
    expect((await move(TUE)).status).toBe(200);
    await person(ute, { name: 'Ute Auch' });
    expect((await last()).status).toBe('agreed');
    await move(THU);
    expect(await wishes(nina)).toHaveLength(1);
    vi.setSystemTime('2027-02-04T02:00:00Z');
    lastMails.length = 0;
    await runHousekeeping(b.db);
    expect((await last()).status).toBe('withdrawn');
    expect(texts('shift_swap_answer')).toEqual([expect.stringContaining('nicht rechtzeitig freigegeben'), expect.stringContaining('nicht rechtzeitig freigegeben')]);
  });

  it('two decisions at the same moment do not get in each other’s way', async () => {
    const { decideSwap } = await import('@/lib/swaps');
    const s = await b.session(boss);
    const actor = { id: null, email: 'x', ip: null };
    const tim = await b.addUser('employee', 'Tim Vierter', {}, nina);
    for (let i = 0; i < 8; i++) {
      await b.db.query(`delete from zt_shifts`);
      const [e, t, u, f] = [await shift(eva), await shift(tom, THU), await shift(ute, WED, '09:00', '17:00'), await shift(tim, THU, '09:00', '17:00')];
      const swap = async (who: [string, string], x: [string, string], status: string) => (await b.db.query<{ id: string }>(`insert into zt_shift_swaps (org_id, user_id, other_id, give_shift, take_shift, give, take, status) select $1, $2, $3, $4, $5, v.a, w.a, $6 from (select ${VERSION} as a from zt_shifts where id = $4) v, (select ${VERSION} as a from zt_shifts where id = $5) w returning id`, [b.orgId, ...who, ...x, status])).rows[0].id;
      const ids = [await swap([eva, tom], [e, t], 'agreed'), await swap([ute, tim], [u, f], 'agreed')];
      await swap([ute, tom], [u, t], 'open');
      await swap([eva, tim], [e, f], 'open');
      const got = await Promise.allSettled(ids.map((id) => decideSwap(b.db, s, actor, id, true)));
      expect(got.map((g) => (g.status === 'rejected' ? String(g.reason?.message) : 'ok'))).toEqual(['ok', 'ok']);
      expect((await rows()).map((r) => r.status).sort()).toEqual(['done', 'done', 'withdrawn', 'withdrawn']);
    }
  });
});

it('ends with the setting, is in the export of both and goes after a while', async () => {
  const own = await shift(eva);
  const thu = await shift(tom, THU);
  await ask(eva, own, thu);
  for (const who of [eva, tom]) {
    await b.as(who);
    const data = JSON.parse(await (await exportApi.GET(new Request('http://x/api/me/export?format=json') as never, { params: {} } as never)).text());
    expect(data.shift_swaps).toMatchObject([{ status: 'open', asked: who === eva, own: { date: who === eva ? WED : THU } }]);
    expect(JSON.stringify(data.shift_swaps)).not.toContain(who === eva ? tom : eva);
  }
  await b.as(boss);
  expect((await b.call(orgApi.PATCH, { method: 'PATCH', body: { shiftHandover: 'off' } })).status).toBe(200);
  expect((await last()).status).toBe('withdrawn');
  await b.db.query(`update zt_shift_swaps set created_at = now() - interval '100 days', give = give || '{"date":"2020-01-01"}', take = take || '{"date":"2020-01-02"}'`);
  await runHousekeeping(b.db);
  expect(await rows()).toEqual([]);
});
