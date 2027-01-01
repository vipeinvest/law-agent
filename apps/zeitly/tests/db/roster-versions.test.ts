import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shifts from '@/app/api/admin/shifts/route';
import * as adopt from '@/app/api/plan/adopt/route';
import { evaluateUserMonth } from '@/lib/period';
import { approvePeriod } from '@/lib/periods';
import { autoAdoptPlans, planForDays, weekPlan } from '@/lib/roster';
import { addDays, toISODate, weekStart } from '@/domain/time';

/** Employees see the plan that was last published; what changes afterwards reaches them with the next publication. */
let b: Bench;
let manager: string;
let u: string;
let other: string;
const MON = '2027-02-01';
const post = async (body: object) => {
  const r = await b.call(shifts.POST, { body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const save = async (date: string, start: string, end: string, more: object = {}) => (await post({ action: 'upsert', shift: { userId: u, date, start, end, breakMinutes: 30, ...more } })).shift.id as string;
const publish = (more: object = {}) => post({ action: 'publish', monday: MON, ...more });
const plan = async (who = u, from = MON, to = addDays(MON, 13)) => Object.entries(await planForDays(b.db, await b.org(), who, from, to, [])).flatMap(([d, l]) => l.map((p) => `${d.slice(8)} ${p.start}-${p.end}`));
const mails = async () => (await b.db.query<{ recipient: string; subject: string }>(`select * from zt_mail_log order by created_at`)).rows;

beforeAll(async () => {
  b = await createBench();
  manager = await b.addUser('manager', 'Nina Leitung', { startDate: '2026-01-01' });
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`update zt_users set active = false where role = 'employee'`);
  u = await b.addUser('employee', 'Lukas Plan', { startDate: '2026-01-01', targetMode: 'plan' }, manager);
  other = await b.addUser('employee', 'Tobias Tausch', { startDate: '2026-01-01' }, manager);
  await b.db.query(`delete from zt_mail_log`);
  await b.as(manager);
});

describe('a published shift that changes', () => {
  it('stays as published, also for the target, until the week is published again', async () => {
    const id = await save('2027-02-02', '08:00', '16:00');
    expect(await plan()).toEqual([]);
    expect(await publish()).toMatchObject({ published: 1, removed: 0, stopped: false });
    await save('2027-02-02', '10:00', '16:00', { id, note: 'Kundentermin' });
    expect(await plan()).toEqual(['02 08:00-16:00']);
    const target = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2027, 2)).summary.targetMinutes;
    expect(await target()).toBe(450);
    await publish();
    expect([await plan(), await target()]).toEqual([['02 10:00-16:00'], 330]);
  });
  it('changed back, there is nothing left to publish', async () => {
    const id = await save('2027-02-02', '08:00', '16:00');
    await publish();
    await save('2027-02-02', '09:00', '16:00', { id });
    await save('2027-02-02', '08:00', '16:00', { id });
    expect(await publish()).toMatchObject({ published: 0, removed: 0 });
  });
  it('taken out: gone with the publication, and it can be taken back before', async () => {
    const id = await save('2027-02-02', '08:00', '16:00');
    expect(await post({ action: 'delete', id: await save('2027-02-03', '08:00', '16:00') })).toEqual({ pending: false });
    await publish();
    expect(await post({ action: 'delete', id })).toEqual({ pending: true });
    expect(await plan()).toEqual(['02 08:00-16:00']);
    const week = await weekPlan(b.db, await b.session(manager), MON);
    expect([week.shifts, week.outdated.map((x) => [x.start, x.removed])]).toEqual([[], [['08:00', true]]]);
    await save('2027-02-02', '08:00', '16:00', { id });
    expect(await publish()).toMatchObject({ published: 0, removed: 0 });
    await post({ action: 'delete', id });
    expect(await publish()).toMatchObject({ published: 0, removed: 1 });
    expect(await plan()).toEqual([]);
  });
  it('given to somebody else or moved to the next week: both sides change together', async () => {
    const [a, c] = [await save('2027-02-02', '08:00', '16:00'), await save('2027-02-03', '08:00', '16:00')];
    await publish();
    await save('2027-02-02', '08:00', '16:00', { id: a, userId: other });
    await save('2027-02-10', '08:00', '16:00', { id: c });
    expect([await plan(), await plan(other)]).toEqual([['02 08:00-16:00', '03 08:00-16:00'], []]);
    await publish();
    expect([await plan(), await plan(other)]).toEqual([['10 08:00-16:00'], ['02 08:00-16:00']]);
  });
});

describe('a change that is not published yet', () => {
  const actor = { id: null, email: 'test', ip: null };
  const day = (n: number) => addDays(toISODate(new Date(), 'Europe/Vienna'), n);
  const auto = () => b.db.query(`update zt_users set employment = employment || '{"autoAdoptPlan":true}' where id = any($1::uuid[])`, [[u, other]]);
  const booked = async (who = u) => (await b.db.query<{ date: string }>(`select date from zt_time_entries where user_id = $1 and deleted_at is null order by date`, [who])).rows.map((r) => r.date);
  const publishOf = (d: string, more: object = {}) => post({ action: 'publish', monday: weekStart(d), force: true, ...more });

  it('keeps the night run from booking the shift; published again it is booked at its new place', async () => {
    await auto();
    const [gone, moved] = [await save(day(-2), '08:00', '12:00'), await save(day(-3), '08:00', '12:00')];
    await publishOf(day(-2));
    await publishOf(day(-3));
    await post({ action: 'delete', id: gone });
    await save(day(-4), '08:00', '12:00', { id: moved });
    expect([(await autoAdoptPlans(b.db)).created, await booked()]).toEqual([0, []]);
    await publishOf(day(-2));
    await publishOf(day(-3));
    expect([(await autoAdoptPlans(b.db)).created, await booked()]).toEqual([1, [day(-4)]]);
  });
  it('a shift that was booked and then moved or handed over is open again there', async () => {
    const [a, c] = [await save(day(-3), '08:00', '12:00'), await save(day(-3), '08:00', '12:00', { userId: other })];
    await publishOf(day(-3));
    await b.as(u);
    expect((await b.call(adopt.POST, { body: { from: day(-3) } })).body.created).toBe(1);
    await b.as(other);
    await b.call(adopt.POST, { body: { from: day(-3) } });
    await b.as(manager);
    await save(day(-1), '08:00', '12:00', { id: a });
    await save(day(-2), '08:00', '12:00', { id: c, userId: u });
    await publishOf(day(-3));
    await b.as(u);
    expect((await b.call(adopt.POST, { body: { from: day(-3), to: day(-1) } })).body.created).toBe(2);
  });
  it('is checked in the week the shift moves to', async () => {
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-10','2027-02-10','vacation','approved')`, [b.orgId, u]);
    const id = await save('2027-02-02', '08:00', '12:00');
    await publish();
    await save('2027-02-10', '08:00', '12:00', { id });
    const r = await publish();
    expect([r.published, r.stopped, r.checks.flatMap((c: { violations: Array<{ code: string }> }) => c.violations.map((v) => v.code))]).toEqual([0, true, ['PLAN_ON_ABSENCE']]);
  });
  it('has to be settled before the month is approved', async () => {
    const [d, last] = ['2026-02-03', '2026-02-10'];
    await save(last, '08:00', '12:00'); // a draft nobody knows does not matter
    const id = await save(d, '08:00', '12:00');
    await publishOf(d);
    await post({ action: 'delete', id });
    const approve = async () => approvePeriod(b.db, await b.session(manager), actor, u, 2026, 2);
    await expect(approve()).rejects.toThrow('unveröffentlichte Änderung am 3.2.2026');
    await publishOf(d);
    expect((await approve()).status).toBe('approved');
  });
  it('of another team is not shown, and one between two teams is left to an admin', async () => {
    const otherManager = await b.addUser('manager', 'Vera Zweitteam', { startDate: '2026-01-01' });
    const id = await save('2027-02-02', '08:00', '16:00', { note: 'intern' });
    await publish();
    const owner = await b.addUser('owner', 'Olga Inhaber', { startDate: '2026-01-01' });
    const theirs = await b.addUser('employee', 'Zoe Zweitteam', { startDate: '2026-01-01' }, otherManager);
    await b.as(owner);
    await save('2027-02-02', '08:00', '16:00', { id, userId: theirs });
    expect((await weekPlan(b.db, await b.session(otherManager), MON)).outdated).toEqual([]);
    for (const m of [manager, otherManager]) {
      await b.as(m);
      expect(await publish()).toMatchObject({ published: 0, foreign: 1 });
    }
    await b.db.query(`update zt_users set active = false where id = $1`, [u]);
    await b.as(owner);
    expect(await publish()).toMatchObject({ published: 1, foreign: 0 });
    expect(await plan(theirs)).toEqual(['02 08:00-16:00']);
  });
  it('published by an instance of the previous version, a shift that was taken out does not come back', async () => {
    const id = await save('2027-02-02', '08:00', '16:00');
    await publish();
    await post({ action: 'delete', id });
    await b.db.query(`update zt_shifts set status = 'published' where status = 'draft'`);
    expect(await plan()).toEqual([]);
  });
});

it('a new shift in another week than the published one is named in the mail', async () => {
  const id = await save('2027-02-02', '08:00', '16:00');
  await publish();
  await b.db.query(`delete from zt_mail_log`);
  await save('2027-02-11', '09:00', '15:00', { id, userId: other });
  vi.mocked(console.info).mockClear();
  await publish();
  const text = vi.mocked(console.info).mock.calls.flat().join('\n');
  expect((await mails()).length).toBe(2);
  expect(text).toMatch(/neu für dich geplant:[\s\S]*09:00–15:00/);
});

it('only people whose plan changed get a mail', async () => {
  const id = await save('2027-02-02', '08:00', '16:00');
  await save('2027-02-02', '08:00', '16:00', { userId: other });
  await publish();
  expect((await mails()).map((m) => m.subject)).toEqual([expect.stringMatching(/^Dienstplan 2027 KW 05 –/), expect.stringMatching(/^Dienstplan 2027 KW 05 –/)]);
  await b.db.query(`delete from zt_mail_log`);
  await post({ action: 'delete', id });
  await publish();
  expect((await mails()).map((m) => m.subject)).toEqual([expect.stringContaining('geändert')]);
});

it('findings stop the publication until the manager decides', async () => {
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-02','2027-02-02','vacation','approved')`, [b.orgId, u]);
  await save('2027-02-02', '08:00', '12:00');
  const r = await publish();
  expect(r).toMatchObject({ published: 0, stopped: true });
  expect(r.checks.flatMap((c: { violations: Array<{ code: string }> }) => c.violations.map((v) => v.code))).toEqual(['PLAN_ON_ABSENCE']);
  expect(await publish({ force: true })).toMatchObject({ published: 1, stopped: false });
});

it('copying a week leaves out days off and holidays', async () => {
  for (const d of ['2026-12-28', '2026-12-29', '2026-12-30']) await save(d, '08:00', '12:00');
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-01-05','2027-01-05','vacation','approved')`, [b.orgId, u]);
  const copy = (more: object = {}) => post({ action: 'copy', fromMonday: '2026-12-28', toMonday: '2027-01-04', ...more });
  expect(await copy()).toEqual({ copied: 1, open: 0, locked: 0, absent: 1, holiday: 1 }); // 6 January is Epiphany
  expect(await copy({ onHolidays: true })).toEqual({ copied: 1, open: 0, locked: 0, absent: 1, holiday: 0 });
});

it('copying a week in turn gives everybody the shifts of the group before', async () => {
  const give = (userId: string, date: string, start: string, end: string, more: object = {}) => post({ action: 'upsert', shift: { userId, date, start, end, breakMinutes: 30, ...more } });
  for (const d of ['2027-02-01', '2027-02-02']) {
    await give(u, d, '06:00', '14:00', { note: 'Presse 1' });
    await give(other, d, '14:00', '22:00');
  }
  const rows = async () => (await b.db.query<{ name: string; date: string; start_time: string; note: string | null }>(`select u.name, s.date::text as date, s.start_time::text as start_time, s.note from zt_shifts s join zt_users u on u.id = s.user_id where s.date between '2027-02-08' and '2027-02-14' and u.id = any($1::uuid[]) order by s.date, s.start_time`, [[u, other]])).rows.map((r) => [r.name, r.date.slice(8), r.start_time.slice(0, 5), r.note]);
  const turn = { action: 'copy', fromMonday: MON, toMonday: '2027-02-08', as: { [u]: other, [other]: u } };
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-09','2027-02-09','vacation','approved')`, [b.orgId, u]);
  expect(await post(turn)).toMatchObject({ copied: 3, absent: 1 });
  const turned = [['Tobias Tausch', '08', '06:00', 'Presse 1'], ['Lukas Plan', '08', '14:00', null], ['Tobias Tausch', '09', '06:00', 'Presse 1']];
  expect(await rows()).toEqual(turned);
  // whoever has a shift on the day already does not get a second one
  expect(await post(turn)).toMatchObject({ copied: 0 });
  await b.db.query(`delete from zt_shifts where date >= '2027-02-08'`);
  await give(u, '2027-02-08', '06:00', '14:00');
  expect(await post(turn)).toMatchObject({ copied: 2, absent: 1 });
});
it('in turn, part-time people only get the shifts of their own days', async () => {
  for (const d of ['2027-02-01', '2027-02-02', '2027-02-03']) await post({ action: 'upsert', shift: { userId: other, date: d, start: '14:00', end: '22:00', breakMinutes: 30 } });
  expect(await post({ action: 'copy', fromMonday: MON, toMonday: '2027-02-08', as: { [u]: other }, only: { [u]: ['2027-02-01', '2027-02-03'] } })).toMatchObject({ copied: 5 });
  expect((await b.db.query<{ date: string }>(`select date::text as date from zt_shifts where user_id = $1 and date >= '2027-02-08' order by 1`, [u])).rows.map((x) => x.date)).toEqual(['2027-02-08', '2027-02-10']);
});
it('nobody gets the shifts of somebody whom the manager does not plan', async () => {
  const boss = await b.addUser('manager', 'Franz Fremd');
  const far = await b.addUser('employee', 'Frieda Fern', { startDate: '2026-01-01' }, boss);
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,'2027-02-01','06:00','14:00','published')`, [b.orgId, far]);
  expect(await post({ action: 'copy', fromMonday: MON, toMonday: '2027-02-08', as: { [u]: far, [far]: u } })).toMatchObject({ copied: 0 });
});

describe('two shifts on one day', () => {
  const day = addDays(toISODate(new Date(), 'Europe/Vienna'), -1);
  const both = () => b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'10:00','14:00','published'), ($1,$2,$3,'17:00','21:00','published')`, [b.orgId, u, day]);
  it('are both shown, and the one that was not clocked can be taken over', async () => {
    await both();
    await b.entry(u, day, '09:55', '14:05');
    const { entries } = (await evaluateUserMonth(b.db, await b.org(), await b.user(u), Number(day.slice(0, 4)), Number(day.slice(5, 7)))).summary.days.find((d) => d.date === day)!;
    expect((await planForDays(b.db, await b.org(), u, day, day, entries))[day].map((p) => [p.start, p.adopted, p.adoptable])).toEqual([['10:00', true, false], ['17:00', false, true]]);
    await b.as(u);
    expect((await b.call(adopt.POST, { body: { from: day } })).body).toEqual({ created: 1, skipped: 1 });
  });
  it('the night run leaves a night shift alone that still runs', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"autoAdoptPlan":true}' where id = $1`, [u]);
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,'2026-12-01','22:00','06:00','published')`, [b.orgId, u]);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-02T02:45:00Z') }); // 03:45
    try {
      expect((await autoAdoptPlans(b.db)).created).toBe(0);
      vi.setSystemTime(new Date('2026-12-03T02:45:00Z'));
      expect((await autoAdoptPlans(b.db)).created).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('the night run books the second one when the first was taken over by hand', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"autoAdoptPlan":true}' where id = $1`, [u]);
    await both();
    await b.db.query(`with e as (insert into zt_time_entries (org_id, user_id, date, start_at, end_at, source, created_by) values ($1,$2,$3::date, ($3 || ' 10:00')::timestamp at time zone 'Europe/Vienna', ($3 || ' 14:00')::timestamp at time zone 'Europe/Vienna', 'plan', $2) returning id) update zt_shifts set adopted_entry_id = (select id from e) where user_id = $2 and start_time = '10:00'`, [b.orgId, u, day]);
    expect((await autoAdoptPlans(b.db)).created).toBe(1);
  });
  it('the night run books both or, once something is booked by hand, none', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"autoAdoptPlan":true}' where id = any($1::uuid[])`, [[u, other]]);
    await both();
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'10:00','14:00','published'), ($1,$2,$3,'17:00','21:00','published')`, [b.orgId, other, day]);
    await b.entry(other, day, '10:00', '14:00');
    expect((await autoAdoptPlans(b.db)).created).toBe(2);
  });
});
