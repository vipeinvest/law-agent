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
const offers = async () => (await b.db.query<{ id: string; shift_id: string; user_id: string; status: string }>(`select id, shift_id, user_id, status from zt_shift_offers order by created_at`)).rows;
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

  it('several days at once, for somebody or open: all of them or none', async () => {
    await plan(nina, { count: 2, also: ['2027-02-04', TUE, '2027-02-05'] });
    expect((await list(nina)).map((x) => x.date)).toEqual([TUE, TUE, '2027-02-04', '2027-02-04', '2027-02-05', '2027-02-05']);
    const some = (also: string[]) => post(nina, { action: 'upsert', shift: { userId: eva, date: '2027-02-26', start: '08:00', end: '12:00', breakMinutes: 0, location: 'office', also } });
    const hers = async () => (await b.db.query<{ date: string }>(`select date from zt_shifts where user_id = $1 order by date`, [eva])).rows.map((x) => x.date);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2027,3,'approved')`, [b.orgId, eva]);
    expect((await some(['2027-02-25', '2027-03-01'])).status).toBe(409);
    expect(await hers()).toEqual([]);
    expect((await some(['2027-02-25'])).status).toBe(200);
    expect(await hers()).toEqual(['2027-02-25', '2027-02-26']);
    await b.db.query(`delete from zt_periods`);
  });

  it('a closed week among several is counted, alone it is refused', async () => {
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location) values ($1,$2,'2027-02-22','08:00','12:00',0,'office')`, [b.orgId, eva]);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2027,3,'approved')`, [b.orgId, eva]);
    const copy = (oneOfMany?: boolean) => post(nina, { action: 'copy', fromMonday: '2027-02-22', toMonday: '2027-03-01', userIds: [eva], oneOfMany });
    expect((await copy()).status).toBe(409);
    const many = await copy(true);
    expect([many.status, many.body.copied, many.body.locked]).toEqual([200, 0, 1]);
    await b.db.query(`delete from zt_periods`);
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

  describe('several of the same shift', () => {
    const same = { date: TUE, start: '10:00', end: '16:00', breakMinutes: 30, location: 'office' };
    const three = async () => {
      await plan(nina, { departmentId: bar, count: 3 });
      return list(nina);
    };
    const ask = async (id: string, userIds: string[]) => post(nina, { action: 'ask', id, userIds, seen: await seen(nina, id) });
    const text = async (like: string) => (await import('@/lib/mail')).getLastMails().find((m) => m.subject.startsWith(like))!.text;

    it('one question is good for all of them: whoever agrees has the next one', async () => {
      const [x, y, z] = await three();
      expect((await post(nina, { action: 'candidates', id: y.id })).body.shift.same).toBe(3);
      await ask(x.id, [eva, tom]);
      expect(await text('Kannst du')).toContain('3 Personen werden gebraucht.');
      expect((await list(nina)).map((o) => [o.asked, o.declined])).toEqual([[2, 0], [2, 0], [2, 0]]);
      expect((await answer(eva, true)).body).toEqual({ accepted: true });
      expect(await text('Eva Frei springt ein')).toContain('Davon sind noch 2 frei. Eine gefragte Person hat noch nicht geantwortet und kann zusagen.');
      expect((await list(nina)).map((o) => [o.id, o.asked])).toEqual([[y.id, 1], [z.id, 1]]);
      expect((await offersFor(b.db, await b.session(tom))).map((o) => o.state)).toEqual(['open']);
      expect((await answer(tom, true)).body).toEqual({ accepted: true });
      expect(await text('Tom Voll springt ein')).toContain('Davon ist noch eine frei, und alle Gefragten haben geantwortet.');
      expect([(await row(x.id)).user_id, (await row(y.id)).user_id]).toEqual([eva, tom]);
      expect((await list(nina)).map((o) => [o.id, o.asked])).toEqual([[z.id, 0]]);
    });

    it('nobody is asked twice, and whoever said no is known at each of them', async () => {
      const [x, y] = await three();
      await ask(x.id, [eva, tom]);
      await ask(y.id, [eva]);
      expect((await offers()).filter((o) => o.user_id === eva)).toHaveLength(1);
      await answer(tom, false);
      const who = (await post(nina, { action: 'candidates', id: y.id })).body.candidates as Array<{ name: string; offer: string | null }>;
      expect(Object.fromEntries(who.filter((c) => c.offer).map((c) => [c.name, c.offer]))).toEqual({ 'Eva Frei': 'open', 'Tom Voll': 'declined' });
      // ended at one of them, ended for all
      expect((await post(nina, { action: 'unask', id: y.id })).body).toEqual({ count: 1, others: 0 });
      expect((await offers()).map((o) => o.status).sort()).toEqual(['declined', 'withdrawn']);
    });

    it('the question goes on when the shift is given away, changed or deleted', async () => {
      const [x, y, z] = await three();
      await ask(x.id, [eva, tom]);
      await post(nina, { action: 'assign', id: x.id, userId: eva, seen: await seen(nina, x.id) });
      expect((await list(nina)).map((o) => o.asked)).toEqual([1, 1]);
      await post(nina, { action: 'open', shift: { id: y.id, date: TUE, start: '11:00', end: '16:00', breakMinutes: 30, location: 'office', departmentId: bar } });
      expect((await list(nina)).map((o) => [o.start, o.asked])).toEqual([['10:00', 1], ['11:00', 0]]);
      // the last one of its kind
      await post(nina, { action: 'open_delete', id: z.id });
      expect((await offers()).map((o) => o.status)).toEqual(['withdrawn', 'withdrawn']);
    });

    it('shifts for other people are not the same', async () => {
      await plan(nina, { departmentId: bar });
      await plan(nina, { departmentId: kitchen });
      const [x] = await list(nina);
      await ask(x.id, [eva, tom]);
      await answer(eva, true);
      expect((await offers()).map((o) => o.status).sort()).toEqual(['accepted', 'withdrawn']);
    });

    it('whoever gets one of them by hand is asked no more', async () => {
      const [x, y] = await three();
      await ask(x.id, [eva, tom]);
      await post(nina, { action: 'assign', id: y.id, userId: eva, seen: await seen(nina, y.id) });
      expect((await offers()).filter((o) => o.status === 'open').map((o) => o.user_id)).toEqual([tom]);
      await answer(tom, false);
      expect(await mails()).toContainEqual(expect.stringContaining('Noch kein Ersatz'));
    });

    it('one of them that needs more or is for others takes no question away', async () => {
      const [x] = await three();
      await ask(x.id, [eva, tom]);
      await post(nina, { action: 'open', shift: { id: x.id, ...same, departmentId: kitchen } });
      expect((await list(boss)).map((o) => [o.departmentId, o.asked]).sort()).toEqual([[bar, 2], [bar, 2], [kitchen, 0]].sort());
      const { rows } = await b.db.query<{ id: string }>(`insert into zt_qualifications (org_id, name) values ($1, 'Staplerschein') returning id`, [b.orgId]);
      const [y] = (await list(nina)).filter((o) => o.departmentId === bar);
      await post(nina, { action: 'open', shift: { id: y.id, ...same, departmentId: bar, needs: [rows[0].id] } });
      expect((await offers()).map((o) => o.status)).toEqual(['open', 'open']);
      expect((await list(nina)).filter((o) => o.departmentId === bar).map((o) => [o.needs.length, o.asked]).sort()).toEqual([[0, 2], [1, 0]]);
    });

    it('a question does not pass on to a shift that whoever asked does not plan', async () => {
      await plan(boss, { departmentId: kitchen });
      await plan(nina, { departmentId: kitchen });
      const [own] = await list(nina);
      await ask(own.id, [eva]);
      await post(nina, { action: 'open_delete', id: own.id });
      expect((await offers()).map((o) => o.status)).toEqual(['withdrawn']);
    });

    it('a question stays where it is when only the same shift of somebody else is like it', async () => {
      await plan(boss, { departmentId: kitchen });
      await plan(nina, { departmentId: kitchen });
      const [own] = await list(nina);
      await ask(own.id, [eva]);
      await post(nina, { action: 'open', shift: { id: own.id, ...same, departmentId: bar } });
      expect((await offers()).map((o) => [o.status, o.shift_id])).toEqual([['open', own.id]]);
    });

    it('whoever ends questions hears that somebody else has asked', async () => {
      await plan(boss, { departmentId: kitchen });
      const [theirs] = await list(boss);
      await post(boss, { action: 'ask', id: theirs.id, userIds: [eva], seen: await seen(boss, theirs.id) });
      await plan(nina, { departmentId: kitchen });
      const [own] = await list(nina);
      expect((await post(nina, { action: 'unask', id: own.id })).body).toEqual({ count: 0, others: 1 });
      expect((await offers()).map((o) => o.status)).toEqual(['open']);
      expect((await post(boss, { action: 'unask', id: theirs.id })).body).toEqual({ count: 1, others: 0 });
      expect((await post(nina, { action: 'unask', id: own.id })).body).toEqual({ count: 0, others: 0 });
    });

    describe('at the same moment', () => {
      it('many are changed while another one comes to their time and goes', async () => {
        const { changeShifts } = await import('@/lib/change-shifts');
        const { deleteOpenShift, saveOpenShift } = await import('@/lib/open-shifts');
        const s = await b.session(boss);
        let i = 0;
        await rounds(async () => {
          for (let n = 0; n < 3; n++) await plan(boss, { departmentId: bar, count: 20 });
          const all = await list(boss);
          const low = '00000000-0000-4000-8000-000000000001';
          await b.db.query(`insert into zt_shifts (id, org_id, date, start_time, end_time, break_minutes, location, department_id) values ($1,$2,$3,'09:00','16:00',30,'office',$4)`, [low, b.orgId, TUE, bar]);
          const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
          const both = await Promise.allSettled([
            changeShifts(b.db, s, actor, { shifts: all.map((x) => ({ id: x.id, userId: null })), remove: false, note: 'Neu' } as never),
            wait((i++ % 12) * 10).then(async () => {
              await saveOpenShift(b.db, s, actor, { id: low, ...same, departmentId: bar, count: 1 } as never);
              await deleteOpenShift(b.db, s, actor, low);
            }),
          ]);
          expect(both.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []))).toEqual([]);
        });
      }, 90_000);

      const actor = { id: null, email: 'x', ip: null };
      const rounds = async (fn: () => Promise<void>) => {
        for (let i = 0; i < 12; i++) {
          for (const t of ['zt_shift_offers', 'zt_shifts']) await b.db.query(`delete from ${t}`);
          await fn();
        }
      };

      it('somebody agrees to another kind: the questions go on', async () => {
        const { answerOffer } = await import('@/lib/replacement');
        const ida = await b.addUser('employee', 'Ida Küche', {}, otto);
        await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
        const [se, sf] = [await b.session(eva), await b.session(far)];
        await rounds(async () => {
          await plan(boss, { departmentId: bar, count: 2 });
          await plan(boss, { departmentId: kitchen, count: 2 });
          const all = await list(boss);
          for (const [dep, who] of [[bar, [eva, tom]], [kitchen, [far, ida]]] as const) {
            const { id } = all.find((o) => o.departmentId === dep)!;
            await post(boss, { action: 'ask', id, userIds: who, seen: await seen(boss, id) });
          }
          const open = await offers();
          await Promise.all([[se, eva] as const, [sf, far] as const].map(([s, u]) => answerOffer(b.db, s, actor, open.find((o) => o.user_id === u)!.id, true)));
          expect((await offers()).filter((o) => o.status === 'open').map((o) => o.user_id).sort()).toEqual([tom, ida].sort());
        });
        await b.db.query(`update zt_users set active = false where id = $1`, [ida]);
      }, 60_000);

      it('two ask the same person: one question', async () => {
        const { askForShift } = await import('@/lib/replacement');
        const [sb, sn] = [await b.session(boss), await b.session(nina)];
        await rounds(async () => {
          const [x, y] = await three();
          const [vx, vy] = [await seen(boss, x.id), await seen(nina, y.id)];
          await Promise.all([askForShift(b.db, sb, actor, x.id, [eva], vx), askForShift(b.db, sn, actor, y.id, [eva], vy)]);
          expect(await offers()).toHaveLength(1);
        });
      }, 60_000);

      it('the questions end while somebody agrees: nothing fails', async () => {
        const { answerOffer, withdrawOffers } = await import('@/lib/replacement');
        const [se, sn] = [await b.session(eva), await b.session(nina)];
        const many = await Promise.all(Array.from({ length: 30 }, (_, i) => b.addUser('employee', `Hilfe ${i}`, {}, nina)));
        let i = 0;
        await rounds(async () => {
          const [x, y] = await three();
          const offered = (await ask(x.id, [eva])) && (await b.db.query<{ offered: string }>(`select offered from zt_shift_offers`)).rows[0].offered;
          for (const u of many) await b.db.query(`insert into zt_shift_offers (org_id, shift_id, user_id, offered, created_by) values ($1,$2,$3,$4,$5)`, [b.orgId, x.id, u, JSON.stringify(offered), nina]);
          const id = (await offers()).find((o) => o.user_id === eva)!.id;
          const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
          const all = await Promise.allSettled([answerOffer(b.db, se, actor, id, true), wait(i++ % 12).then(() => withdrawOffers(b.db, sn, actor, y.id))]);
          expect(all.flatMap((r) => (r.status === 'rejected' && (r.reason as { status?: number }).status !== 409 ? [String(r.reason)] : []))).toEqual([]);
        });
        await b.db.query(`delete from zt_shift_offers`);
        await b.db.query(`update zt_users set active = false where id = any($1::uuid[])`, [many]);
      }, 60_000);
    });

    it('two who agree at the same moment both have one', async () => {
      const [x] = await three();
      await ask(x.id, [eva, tom]);
      const { answerOffer } = await import('@/lib/replacement');
      const open = await offers();
      const [se, st] = [await b.session(eva), await b.session(tom)];
      const both = await Promise.all([[se, eva], [st, tom]].map(([s, u]) => answerOffer(b.db, s as typeof se, { id: null, email: 'x', ip: null }, open.find((o) => o.user_id === u)!.id, true)));
      expect(both).toEqual([{ accepted: true }, { accepted: true }]);
      expect(await list(nina)).toHaveLength(1);
    });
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

  describe('copying the week before', () => {
    const NEXT = '2027-02-08';
    const copy = async (by: string, more: object = {}) => (await post(by, { action: 'copy', fromMonday: MON, toMonday: NEXT, ...more })).body;
    const next = async (by = boss) => (await openShifts(b.db, await b.session(by), NEXT, '2027-02-14')).map((x) => [x.date, x.start, x.departmentId]);
    const has = async (userId: string, date = TUE, more: object = {}) => post(boss, { action: 'upsert', shift: { userId, date, start: '08:00', end: '12:00', breakMinutes: 0, location: 'office', ...more } });

    it('takes open shifts along, and again only what is missing', async () => {
      await plan(nina, { departmentId: bar, count: 2, note: 'Theke' });
      await plan(otto, { departmentId: kitchen });
      expect(await copy(nina)).toMatchObject({ copied: 0, open: 2 }); // not those of the other department
      expect(await next()).toEqual([['2027-02-09', '10:00', bar], ['2027-02-09', '10:00', bar]]);
      expect(await copy(nina)).toMatchObject({ copied: 0, open: 0 });
      // somebody took one of them: it is not needed a second time
      const [x] = await openShifts(b.db, await b.session(nina), NEXT, '2027-02-14');
      expect(x.note).toBe('Theke');
      await post(nina, { action: 'assign', id: x.id, userId: eva, seen: await seen(nina, x.id) });
      expect(await copy(nina)).toMatchObject({ copied: 0, open: 0 });
      await post(nina, { action: 'open_delete', id: (await openShifts(b.db, await b.session(nina), NEXT, '2027-02-14'))[0].id });
      expect(await copy(nina)).toMatchObject({ copied: 0, open: 1 });
      // for some people only: open shifts stay out of it
      await b.db.query(`delete from zt_shifts where date >= $1`, [NEXT]);
      expect(await copy(nina, { userIds: [eva] })).toMatchObject({ copied: 0, open: 0 });
    });

    it('shifts of people who are away become open ones when asked for', async () => {
      await has(eva);
      await has(tom);
      await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,'vacation','approved')`, [b.orgId, eva, '2027-02-09']);
      expect(await copy(boss)).toEqual({ copied: 1, open: 0, locked: 0, absent: 1, holiday: 0 });
      expect(await next()).toEqual([]);
      expect(await copy(boss, { absentAsOpen: true })).toEqual({ copied: 0, open: 1, locked: 0, absent: 0, holiday: 0 });
      expect(await next()).toEqual([['2027-02-09', '08:00', bar]]);
      // it is taken care of now
      expect(await copy(boss)).toEqual({ copied: 0, open: 0, locked: 0, absent: 0, holiday: 0 });
      expect(await copy(boss, { absentAsOpen: true })).toMatchObject({ open: 0 });
      await b.db.query(`delete from zt_absences`);
    });

    it('only a shift of the same department and place counts as there already', async () => {
      // somebody of the kitchen works at the same time
      await plan(nina, { departmentId: bar });
      await has(far, '2027-02-09', { start: '10:00', end: '16:00' });
      expect(await copy(nina)).toMatchObject({ open: 1 });
      expect(await copy(boss)).toMatchObject({ open: 0 });
      expect(await next()).toEqual([['2027-02-09', '10:00', bar]]);

      await b.db.query(`delete from zt_shifts`);
      await plan(boss, { departmentId: bar });
      await plan(boss, { departmentId: kitchen, location: 'field' });
      expect(await copy(otto)).toMatchObject({ open: 1 });
      expect(await copy(boss)).toMatchObject({ open: 1 });
      expect((await next()).map((x) => x[2]).sort()).toEqual([bar, kitchen].sort());
      // one of two places is taken out and comes back as it was
      const gone = (await openShifts(b.db, await b.session(boss), NEXT, '2027-02-14')).find((x) => x.location === 'office')!;
      await post(boss, { action: 'open_delete', id: gone.id });
      await copy(boss);
      expect((await openShifts(b.db, await b.session(boss), NEXT, '2027-02-14')).map((x) => x.location).sort()).toEqual(['field', 'office']);
    });

    it('a closed month of the people does not hold up the open shifts', async () => {
      await has(eva);
      await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2027,2,'approved')`, [b.orgId, eva]);
      expect((await post(boss, { action: 'copy', fromMonday: MON, toMonday: NEXT })).status).toBe(409);
      await plan(boss);
      expect(await copy(boss)).toMatchObject({ copied: 0, open: 1, locked: 1 });
      await b.db.query(`delete from zt_periods`);
    });

    it('two at the same moment add them once, holidays stay free', async () => {
      await plan(boss, { count: 3 });
      const both = await Promise.all([copy(boss), copy(boss)]);
      expect(both.map((r) => r.open).sort()).toEqual([0, 3]);
      const epiphany = { action: 'copy', fromMonday: '2026-12-28', toMonday: '2027-01-04' };
      await plan(boss, { date: '2026-12-30' });
      expect((await post(boss, epiphany)).body).toMatchObject({ open: 0, holiday: 1 });
      expect((await post(boss, { ...epiphany, onHolidays: true })).body).toMatchObject({ open: 1, holiday: 0 });
    });
  });

  it('goes with the yearly deletion like every old shift', async () => {
    await b.db.query(`insert into zt_shifts (org_id, date, start_time, end_time) values ($1, '2015-03-02', '08:00', '12:00')`, [b.orgId]);
    await plan(nina);
    await runRetention(b.db, b.orgId, { id: boss, email: 'x', ip: null });
    expect((await b.db.query(`select date::text as date from zt_shifts`)).rows).toEqual([{ date: TUE }]);
  });
});
