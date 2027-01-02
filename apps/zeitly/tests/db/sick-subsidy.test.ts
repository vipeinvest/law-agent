import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { POST } from '@/app/api/admin/sick-claims/route';
import { addDays, addYears, isoWeekday, toISODate } from '@/domain/time';
import { averageStaff, subsidyList, toClaim } from '@/lib/sick-subsidy';
import { listUsers } from '@/lib/repo';
import { upcoming } from '@/lib/upcoming';

let b: Bench;
let boss: string;
let office: string;
const today = toISODate(new Date(), 'Europe/Vienna');
const ago = (days: number) => addDays(today, -days);

beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Berta Boss', { startDate: '2020-01-01' });
  office = await b.addUser('payroll', 'Lena Lohn');
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.db.query(`delete from zt_sick_claims`);
  await b.db.query(`delete from zt_absences`);
});

const sick = async (userId: string, from: string, to: string, more: { type?: string; status?: string; deleted?: boolean } = {}) =>
  b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, created_by, deleted_at) values ($1,$2,$3,$4,$5,$6,$2,$7)`, [b.orgId, userId, from, to, more.type ?? 'sick', more.status ?? 'approved', more.deleted ? new Date() : null]);
const list = async () => (await subsidyList(b.db, await b.org(), today)).cases.map((c) => [c.name, c.from, c.state, c.subsidy]);
const mark = async (userId: string, from: string, to: string, status: 'claimed' | 'skipped' | null) => b.call(POST, { body: { userId, from, to, status } });

describe('subsidy for sick leave', () => {
  it('lists what can be claimed: ended, longer than ten days, not older than three years', async () => {
    const ida = await b.addUser('employee', 'Ida Innsbruck', { startDate: '2015-01-01' });
    await sick(ida, ago(400), ago(381)); // 20 days
    await sick(ida, ago(300), ago(291)); // 10 days
    await sick(ida, ago(200), ago(198)); // 3 days
    await sick(ida, ago(150), ago(120), { type: 'vacation' });
    await sick(ida, ago(110), ago(90), { deleted: true });
    await sick(ida, ago(12), addDays(today, 2));
    const [limit, tooOld] = [addDays(addYears(today, -3), 1), addYears(today, -3)];
    const old = await b.addUser('employee', 'Otto Alt', { startDate: '2015-01-01' });
    const older = await b.addUser('employee', 'Olga Älter', { startDate: '2015-01-01' });
    await sick(old, limit, addDays(limit, 13));
    await sick(older, tooOld, addDays(tooOld, 5));
    await sick(older, addDays(tooOld, 6), addDays(tooOld, 20)); // began before, in two parts
    expect(await list()).toEqual([
      ['Otto Alt', limit, 'open', 4],
      ['Ida Innsbruck', ago(400), 'open', 10],
      ['Ida Innsbruck', ago(300), 'short', 0],
      ['Ida Innsbruck', ago(12), 'running', 5],
    ]);
    // the one that ends today is still running, and only the first is urgent
    expect((await upcoming(b.db, await b.org(), today)).filter((x) => x.kind === 'subsidy')).toEqual([{ id: old, name: 'Otto Alt', date: today, kind: 'subsidy' }]);
  });

  it('is marked by an admin or the payroll office, and the mark can be taken back', async () => {
    const eva = await b.addUser('employee', 'Eva Eins', { startDate: '2020-01-01' }, boss);
    const [from, to] = [ago(60), ago(40)];
    await sick(eva, from, to);
    const boss2 = await b.addUser('manager', 'Max Manager');
    for (const who of [eva, boss2]) {
      await b.as(who);
      expect((await mark(eva, from, to, 'claimed')).status).toBe(401);
    }
    await b.as(office);
    expect((await mark(eva, from, to, 'claimed')).status).toBe(200);
    expect(await list()).toEqual([['Eva Eins', from, 'claimed', 11]]);
    await b.as(boss);
    expect((await mark(eva, from, to, 'skipped')).status).toBe(200);
    expect(await list()).toEqual([['Eva Eins', from, 'skipped', 11]]);
    expect((await mark(eva, from, to, null)).status).toBe(200);
    expect(await list()).toEqual([['Eva Eins', from, 'open', 11]]);
    const { rows } = await b.db.query<{ after: object }>(`select after from zt_audit_log where action = 'sick_claim.set' and entity_id = $1 order by id`, [eva]);
    expect(rows.map((r) => r.after)).toEqual(['claimed', 'skipped', null].map((status) => ({ user_id: eva, status })));
  });

  it('a sick leave that changed after its mark is up again, with what was noted', async () => {
    const uwe = await b.addUser('employee', 'Uwe Unklar', { startDate: '2020-01-01' });
    await sick(uwe, ago(60), ago(40));
    await b.as(boss);
    const change = async (from: string, to: string) => b.db.query(`update zt_absences set date_from = $2, date_to = $3 where user_id = $1`, [uwe, from, to]);
    const found = async () => (await subsidyList(b.db, await b.org(), today)).cases[0];
    for (const [from, to] of [[ago(59), ago(40)], [ago(80), ago(40)], [ago(60), ago(10)], [ago(60), addDays(today, 5)]]) {
      await change(ago(60), ago(40));
      for (const status of ['claimed', 'skipped'] as const) {
        expect((await mark(uwe, ago(60), ago(40), status)).status).toBe(200);
        await change(from, to);
        expect(await found()).toMatchObject({ state: 'check', from, to, marks: [{ from: ago(60), to: ago(40), status }] });
        expect(toClaim([await found()])).toHaveLength(1);
        await change(ago(60), ago(40));
      }
      await change(from, to);
      expect((await mark(uwe, ago(60), ago(40), 'claimed')).status).toBe(409); // from a page opened before
      expect((await mark(uwe, from, to, 'claimed')).status).toBe(200);
      expect((await found()).state).toBe('claimed');
      expect((await b.db.query(`select 1 from zt_sick_claims where user_id = $1`, [uwe])).rows).toHaveLength(1);
      await mark(uwe, from, to, null);
      expect((await found()).marks).toEqual([]);
    }
  });

  it('marks survive when sick leaves are joined or split', async () => {
    const pia = await b.addUser('employee', 'Pia Puzzle', { startDate: '2020-01-01' });
    await sick(pia, ago(100), ago(80));
    await sick(pia, ago(70), ago(50));
    await b.as(boss);
    await mark(pia, ago(100), ago(80), 'skipped');
    await mark(pia, ago(70), ago(50), 'claimed');
    await sick(pia, ago(79), ago(71));
    const cases = async () => (await subsidyList(b.db, await b.org(), today)).cases;
    expect(await cases()).toMatchObject([{ state: 'check', from: ago(100), to: ago(50), marks: [{ status: 'skipped' }, { status: 'claimed' }] }]);
    await mark(pia, ago(100), ago(50), 'claimed');
    await b.db.query(`delete from zt_absences where user_id = $1`, [pia]);
    await sick(pia, ago(100), ago(86));
    await sick(pia, ago(70), ago(50));
    expect((await cases()).map((c) => c.state)).toEqual(['check', 'check']);
    await mark(pia, ago(100), ago(86), 'claimed');
    expect(await cases()).toMatchObject([{ state: 'claimed' }, { state: 'check', marks: [{ from: ago(85), to: ago(50), status: 'claimed' }] }]);
    await mark(pia, ago(70), ago(50), 'claimed');
    expect((await cases()).map((c) => c.state)).toEqual(['claimed', 'claimed']);
  });

  it('a claim stays known when its sick leave is gone, or is no longer long enough', async () => {
    const gerd = await b.addUser('employee', 'Gerd Gelöscht', { startDate: '2020-01-01' });
    await sick(gerd, ago(60), ago(40));
    await b.as(boss);
    await mark(gerd, ago(60), ago(40), 'claimed');
    const now = async () => subsidyList(b.db, await b.org(), today);
    await b.db.query(`update zt_absences set date_to = $2 where user_id = $1`, [gerd, ago(58)]);
    expect((await now()).cases).toMatchObject([{ state: 'check', days: 3 }]);
    await b.db.query(`update zt_absences set date_from = $2, date_to = $3 where user_id = $1`, [gerd, ago(39), ago(19)]);
    expect(await now()).toMatchObject({ cases: [{ state: 'open' }], gone: [{ name: 'Gerd Gelöscht', from: ago(60), to: ago(40) }] });
    expect((await mark(gerd, ago(60), ago(40), 'claimed')).status).toBe(409);
    expect((await mark(gerd, ago(60), ago(40), null)).status).toBe(200);
    expect((await now()).gone).toEqual([]);
  });

  it('the rest of a mark never counts as noted, and is kept for a part that is still short', async () => {
    const rosa = await b.addUser('employee', 'Rosa Rest', { startDate: '2020-01-01' });
    const set = async (...days: Array<[number, number]>) => {
      await b.db.query(`delete from zt_absences where user_id = $1`, [rosa]);
      for (const [from, to] of days) await sick(rosa, ago(from), ago(to));
    };
    const states = async () => (await subsidyList(b.db, await b.org(), today)).cases.map((c) => c.state);
    await b.as(boss);
    await set([100, 50]);
    await mark(rosa, ago(100), ago(50), 'claimed');
    await set([100, 80], [70, 50]);
    await mark(rosa, ago(100), ago(80), 'skipped');
    await set([79, 50]);
    expect(await states()).toEqual(['check']);
    await mark(rosa, ago(79), ago(50), 'claimed');
    expect(await states()).toEqual(['claimed']);
    await set([79, 60], [52, 50]);
    await mark(rosa, ago(79), ago(60), 'claimed');
    await set([79, 60], [52, 30]);
    expect(await states()).toEqual(['claimed', 'check']);
  });

  it('days are used up by what is or can be claimed only', async () => {
    const dora = await b.addUser('employee', 'Dora Doppelt', { startDate: `${Number(today.slice(0, 4)) - 5}-${addDays(today, 1).slice(5)}` });
    await sick(dora, ago(190), ago(150)); // 41 days: 31
    await sick(dora, ago(100), ago(60));
    const days = async () => (await list()).map((c) => [c[2], c[3]]);
    expect(await days()).toEqual([['open', 31], ['open', 11]]);
    await b.as(boss);
    await mark(dora, ago(190), ago(150), 'skipped');
    expect((await days())[1]).toEqual(['open', 31]);
    await b.db.query(`update zt_absences set date_to = $2 where user_id = $1 and date_from = $3`, [dora, ago(148), ago(190)]);
    expect(await days()).toEqual([['check', 33], ['open', 9]]);
  });

  it('a long one can be claimed while it goes on, as the pay ends before; one still to come is not listed', async () => {
    const rita = await b.addUser('employee', 'Rita Ruht', { startDate: '2015-01-01' });
    const from = addDays(addYears(today, -3), 6);
    await sick(rita, from, addDays(today, 30));
    const kurt = await b.addUser('employee', 'Kurt Kurz', { startDate: '2015-01-01' });
    await sick(kurt, ago(3), addDays(today, 2));
    await sick(kurt, addDays(today, 9), addDays(today, 40));
    expect((await list()).map((c) => [c[0], c[2]])).toEqual([['Rita Ruht', 'running']]);
    expect((await upcoming(b.db, await b.org(), today)).filter((x) => x.kind === 'subsidy')).toMatchObject([{ id: rita, date: addDays(today, 5) }]);
    await b.as(boss);
    expect((await mark(rita, from, addDays(today, 30), 'claimed')).status).toBe(200);
    expect((await upcoming(b.db, await b.org(), today)).filter((x) => x.kind === 'subsidy')).toEqual([]);
    expect((await mark('00000000-0000-4000-8000-000000000000', ago(20), today, 'claimed')).status).toBe(409);
  });

  it('days off by roster or by the company’s own holidays do not end a sick leave', async () => {
    const paul = await b.addUser('employee', 'Paul Plan', { startDate: '2020-01-01', targetMode: 'plan' });
    const shift = (n: number) => b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'08:00','16:00','published')`, [b.orgId, paul, ago(n)]);
    await sick(paul, ago(60), ago(56));
    await sick(paul, ago(53), ago(49));
    expect((await list()).map((c) => c[1])).toEqual([ago(60)]);
    expect((await subsidyList(b.db, await b.org(), today)).cases[0]).toMatchObject({ days: 12, gap: true });
    await shift(54);
    expect((await list()).map((c) => c[2])).toEqual(['short', 'short']);

    await b.db.query(`delete from zt_absences`);
    const hans = await b.addUser('employee', 'Hans Haus', { startDate: '2020-01-01' });
    let day = ago(60);
    while (isoWeekday(day) !== 3) day = addDays(day, -1); // a Wednesday off
    await sick(hans, addDays(day, -5), addDays(day, -1));
    await sick(hans, addDays(day, 1), addDays(day, 6));
    expect(await list()).toHaveLength(2);
    const { settings } = await b.org();
    await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ extraHolidays: { [day.slice(5)]: 1 } })]);
    expect((await list()).map((c) => c[2])).toEqual(['open']);
    await b.db.query(`update zt_orgs set settings = $2 where id = $1`, [b.orgId, JSON.stringify(settings)]);
  });

  it('looks at the size of the company in the year before each sick leave; owners are no employees', async () => {
    const nora = await b.addUser('employee', 'Nora Norm', { startDate: '2015-01-01' });
    await sick(nora, ago(1000), ago(980));
    await sick(nora, ago(20), ago(5));
    const chef = await b.addUser('owner', 'Carla Chefin');
    await sick(chef, ago(50), ago(20));
    await b.db.query(`insert into zt_users (org_id, name, role, active, employment) select $1, 'Viele ' || n, 'employee', true, $2::jsonb from generate_series(1, 60) n`, [b.orgId, JSON.stringify({ startDate: ago(700) })]);
    const { cases } = await subsidyList(b.db, await b.org(), today);
    expect(cases.map((c) => [c.name, c.from, c.staff > 50])).toEqual([['Nora Norm', ago(1000), false], ['Nora Norm', ago(20), true]]);
    expect(toClaim(cases).map((c) => c.from)).toEqual([ago(1000)]);
    await b.db.query(`delete from zt_users where name like 'Viele %'`);
  });

  it('counts who was employed in the year before, without owners and the payroll office', async () => {
    const org = await b.org();
    const all = await listUsers(b.db, org.id, { includeInactive: true });
    const only = (...names: string[]) => all.filter((u) => names.includes(u.name));
    expect(averageStaff(only('Berta Boss', 'Lena Lohn', 'Eva Eins'), org, today)).toBe(2);
    expect(averageStaff([{ ...only('Eva Eins')[0], employment: {} } as (typeof all)[number]], org, today)).toBe(1); // no first day known
    const half = { ...only('Eva Eins')[0], employment: { startDate: '2020-01-01', endDate: ago(180) } } as (typeof all)[number];
    expect(averageStaff([half], org, today)).toBeCloseTo(0.5, 1);
    expect(averageStaff([{ ...half, role: 'owner' }], org, today)).toBe(0);
  });
});

it('nothing was paid on during the sick leave of a free contract', async () => {
  await sick(await b.addUser('employee', 'Kim Kurs', { startDate: '2015-01-01', freelance: true }), ago(400), ago(381));
  expect(await list()).toEqual([]);
});
