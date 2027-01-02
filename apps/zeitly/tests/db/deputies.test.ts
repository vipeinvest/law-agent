import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as single from '@/app/api/absences/[id]/route';
import * as absences from '@/app/api/absences/route';
import * as api from '@/app/api/admin/deputies/route';
import * as users from '@/app/api/admin/users/route';
import * as mine from '@/app/api/me/export/route';
import { listDeputies, listGaps } from '@/lib/deputies';
import { runHousekeeping } from '@/lib/maintenance';
import { visibleUsers } from '@/lib/repo';
import { leadsOf } from '@/lib/team';
import { addDays, isoWeekday, toISODate } from '@/domain/time';

let b: Bench;
let [admin, nina, paul, max, eva] = ['', '', '', '', ''];
const today = toISODate(new Date(), 'Europe/Vienna');
const day = (n: number) => addDays(today, n);

beforeAll(async () => {
  b = await createBench();
  admin = await b.addUser('owner', 'Olga Owner');
  nina = await b.addUser('manager', 'Nina', {}, admin);
  paul = await b.addUser('manager', 'Paul', {}, nina);
  max = await b.addUser('employee', 'Max', {}, nina);
  eva = await b.addUser('employee', 'Eva', {}, paul);
});
beforeEach(async () => {
  await b.db.query('delete from zt_deputies');
  await b.db.query('delete from zt_absences');
});
afterAll(() => b.close());

const enter = (body: Record<string, unknown> = {}) => b.call(api.POST, { body: { id: randomUUID(), userId: nina, deputyId: paul, from: today, to: day(5), ...body } });
const remove = (id: string) => b.call(api.DELETE, { method: 'DELETE', body: { id } });
const seen = async (id: string) => (await visibleUsers(b.db, await b.user(id))).map((u) => u.name).sort();
const away = (id: string, from: string, to: string, status = 'approved') => b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation',$3,$4,$5)`, [b.orgId, id, from, to, status]);
const told = async (id: string) => (await leadsOf(b.db, await b.user(id), id)).map((m) => m.name);

describe('standing in for somebody who leads a team', () => {
  it('lasts from the first to the last day and gives the team, not the person', async () => {
    expect(await seen(paul)).toEqual(['Eva', 'Paul']);
    await b.as(nina);
    expect((await enter({ from: day(1), to: day(3) })).status).toBe(201);
    expect(await seen(paul)).toEqual(['Eva', 'Paul']);
    await b.db.query(`update zt_deputies set date_from = $1, date_to = $1`, [today]);
    expect(await seen(paul)).toEqual(['Eva', 'Max', 'Paul']);
    expect(await seen(nina)).toEqual(['Max', 'Nina', 'Paul']);
    await b.db.query(`update zt_deputies set date_from = $1, date_to = $1`, [day(-1)]);
    expect(await seen(paul)).toEqual(['Eva', 'Paul']);
  });

  it('decides requests of the team, never the own one', async () => {
    await away(max, day(10), day(11), 'requested');
    await away(paul, day(20), day(21), 'requested');
    const idOf = async (u: string) => (await b.db.query<{ id: string }>('select id from zt_absences where user_id = $1', [u])).rows[0].id;
    const decide = async (u: string) => (await b.call(single.PATCH, { method: 'PATCH', params: { id: await idOf(u) }, body: { status: 'approved' } })).status;
    await b.as(paul);
    expect(await decide(max)).toBe(404);
    await b.as(nina);
    await enter();
    await b.as(paul);
    expect(await decide(max)).toBe(200);
    expect(await decide(paul)).toBe(403);
    expect((await b.call(absences.GET, { url: `/?from=${today}&to=${day(30)}&userId=${nina}` })).status).toBe(404);
  });

  it('is refused to people without a team of their own and for others', async () => {
    await b.as(max);
    expect((await enter()).status).toBe(401);
    await b.as(paul);
    expect((await enter()).status).toBe(403);
    expect((await enter({ userId: paul, deputyId: max })).status).toBe(400);
    expect((await enter({ userId: paul, deputyId: paul })).status).toBe(400);
    expect((await enter({ userId: paul, deputyId: nina, from: day(-3), to: day(-1) })).status).toBe(400);
    expect((await enter({ userId: paul, deputyId: nina, to: day(400) })).status).toBe(400);
    await b.as(admin);
    expect((await enter({ userId: max })).status).toBe(400);
    expect((await enter()).status).toBe(201);
  });

  it('takes one person at a time, and the same form only once', async () => {
    await b.as(nina);
    const id = randomUUID();
    expect((await enter({ id })).status).toBe(201);
    expect((await enter({ id })).status).toBe(201);
    expect((await enter({ id, to: day(6) })).status).toBe(409);
    expect((await enter({ deputyId: admin, from: day(5), to: day(9) })).status).toBe(409);
    expect((await enter({ deputyId: admin, from: day(6), to: day(9) })).status).toBe(201);
    expect((await listDeputies(b.db, await b.session(nina))).map((d) => d.deputy)).toEqual(['Paul', 'Olga Owner']);
  });

  it('ends at once when it is taken out, by the person or an admin', async () => {
    await b.as(nina);
    const id = randomUUID();
    await enter({ id });
    await b.as(paul);
    expect((await remove(id)).status).toBe(403);
    await b.as(nina);
    expect((await remove(id)).status).toBe(200);
    expect((await remove(id)).status).toBe(200);
    expect(await seen(paul)).toEqual(['Eva', 'Paul']);
    expect((await b.db.query(`select action from zt_audit_log where action like 'deputy.%' and entity_id = $1 order by at desc limit 2`, [nina])).rows.map((r) => r.action)).toEqual(['deputy.delete', 'deputy.create']);
  });

  it('gives no rights to somebody who no longer leads', async () => {
    await b.as(nina);
    await enter();
    await b.db.query(`update zt_users set role = 'employee' where id = $1`, [paul]);
    expect(await seen(paul)).toEqual(['Paul']);
    expect(await told(max)).toEqual(['Nina']);
    expect((await listDeputies(b.db, await b.session(nina)))[0].void).toBe('deputy');
    await b.db.query(`update zt_users set role = 'manager' where id = $1`, [paul]);
    // nor when the one who is away does not
    for (const change of [`role = 'employee'`, 'active = false']) {
      await b.db.query(`update zt_users set ${change} where id = $1`, [nina]);
      expect(await seen(paul)).toEqual(['Eva', 'Paul']);
      expect(await told(max)).toEqual(['Olga Owner']);
      expect((await listDeputies(b.db, await b.session(paul)))[0].void).toBe('user');
      await b.db.query(`update zt_users set role = 'manager', active = true where id = $1`, [nina]);
    }
  });
});

describe('who hears of a request', () => {
  it('the manager, whoever stands in, and the admins when nobody is there', async () => {
    expect(await told(max)).toEqual(['Nina']);
    await away(nina, day(-1), day(4));
    expect(await told(max)).toEqual(['Nina', 'Olga Owner']);
    await b.as(nina);
    await enter();
    expect(await told(max)).toEqual(['Nina', 'Paul']);
    await away(paul, today, today);
    expect(await told(max)).toEqual(['Nina', 'Paul', 'Olga Owner']);
    // whoever asks does not decide
    expect(await told(paul)).toEqual(['Nina', 'Olga Owner']);
    expect(await told(admin)).toEqual([]);
  });

  it('points out longer absences without anybody standing in', async () => {
    await away(nina, day(10), day(16));
    await away(paul, day(10), day(11));
    await away(max, day(10), day(16));
    const gaps = async (id: string) => (await listGaps(b.db, await b.session(id))).map((g) => [g.name, g.from, g.to]);
    expect(await gaps(nina)).toEqual([['Nina', day(10), day(16)]]);
    expect(await gaps(admin)).toEqual([['Nina', day(10), day(16)]]);
    expect(await gaps(paul)).toEqual([]);
    await b.as(nina);
    await enter({ from: day(10), to: day(16) });
    expect(await gaps(nina)).toEqual([]);
    await away(nina, day(17), day(25));
    expect(await gaps(nina)).toEqual([['Nina', day(17), day(25)]]);
    await away(paul, day(12), day(12));
    expect((await listDeputies(b.db, await b.session(paul)))[0].away).toBe(true);
  });

  it('days off that only a weekend parts are one absence', async () => {
    let friday = day(7);
    while (isoWeekday(friday) !== 5) friday = addDays(friday, 1);
    await away(nina, friday, friday);
    await away(nina, addDays(friday, 3), addDays(friday, 3));
    expect((await listGaps(b.db, await b.session(nina))).map((g) => [g.from, g.to])).toEqual([[friday, addDays(friday, 3)]]);
  });

  it('it can be taken out after the trial, and nobody leads themselves', async () => {
    await b.as(nina);
    const id = randomUUID();
    await enter({ id });
    await b.db.query(`update zt_orgs set trial_ends_at = now() - interval '1 day' where id = $1`, [b.orgId]);
    expect((await enter({ from: day(6), to: day(7) })).status).toBe(402);
    expect((await remove(id)).status).toBe(200);
    await b.db.query(`update zt_orgs set trial_ends_at = null where id = $1`, [b.orgId]);
    await b.as(admin);
    expect((await b.call(users.PATCH, { method: 'PATCH', body: { id: nina, managerId: nina } })).status).toBe(400);
  });

  it('is part of what both get about themselves', async () => {
    await b.as(nina);
    await enter();
    for (const [who, kind, other] of [[nina, 'represented_by', 'Paul'], [paul, 'represents', 'Nina']]) {
      await b.as(who);
      const { body } = await b.call(mine.GET, { url: '/?format=json' });
      expect(body.deputies).toEqual([{ kind, name: other, date_from: today, date_to: day(5) }]);
      expect(JSON.stringify(body)).toContain('deputy.create');
    }
  });

  it('old ones are cleared away', async () => {
    await b.as(nina);
    await enter();
    await b.db.query(`update zt_deputies set date_from = $1, date_to = $1`, [day(-120)]);
    await runHousekeeping(b.db);
    expect((await b.db.query('select 1 from zt_deputies')).rows).toEqual([]);
  });
});
