import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shifts from '@/app/api/admin/shifts/route';
import * as adopt from '@/app/api/plan/adopt/route';
import { evaluateUserMonth } from '@/lib/period';
import { autoAdoptPlans, planForDays, weekPlan } from '@/lib/roster';
import { addDays, toISODate } from '@/domain/time';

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
  expect(await copy()).toEqual({ copied: 1, locked: 0, absent: 1, holiday: 1 }); // 6 January is Epiphany
  expect(await copy({ onHolidays: true })).toEqual({ copied: 1, locked: 0, absent: 1, holiday: 0 });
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
  it('the night run books both or, once something is booked by hand, none', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"autoAdoptPlan":true}' where id = any($1::uuid[])`, [[u, other]]);
    await both();
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'10:00','14:00','published'), ($1,$2,$3,'17:00','21:00','published')`, [b.orgId, other, day]);
    await b.entry(other, day, '10:00', '14:00');
    expect((await autoAdoptPlans(b.db)).created).toBe(2);
  });
});
