import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import { openShifts } from '@/lib/replacement';
import { checkWeek } from '@/lib/roster';

/** The open shifts of a week find their people by themselves: by law, contract, skills and wishes, as a draft. */
let b: Bench;
let boss: string;
const MON = '2027-02-01';
const day = (i: number) => new Date(Date.UTC(2027, 1, 1 + i)).toISOString().slice(0, 10);
const post = async (body: Record<string, unknown>) => {
  await b.as(boss);
  return b.call(shiftsApi.POST, { body });
};
const open = (dates: string[], start: string, end: string, more: object = {}) => post({ action: 'open', shift: { date: dates[0], also: dates.slice(1), start, end, breakMinutes: 0, location: 'office', ...more } });
const waiting = async () => openShifts(b.db, await b.session(boss), MON, day(6));
const who = async () => (await post({ action: 'fill_who', monday: MON })).body.people as Array<{ userId: string; name: string; left: number; chosen: boolean }>;
/** As the page does it: one after the other. */
const fill = async () => {
  const out: Array<{ id: string; userId: string | null; name?: string; departmentId?: string | null; why?: string }> = [];
  const userIds = (await who()).filter((p) => p.chosen).map((p) => p.userId);
  for (const x of await waiting()) out.push({ id: x.id, ...(await post({ action: 'fill', id: x.id, userIds })).body });
  return out;
};
const person = (name: string, weekly: number, more: object = {}) => b.addUser('employee', name, { weeklyMinutes: weekly, targetMode: 'plan', ...more });
const plan = async () => (await b.db.query<{ name: string; date: string; start_time: string; status: string }>(`select u.name, x.date, x.start_time, x.status from zt_shifts x join zt_users u on u.id = x.user_id where x.deleted_at is null order by x.date, x.start_time`)).rows;
const all = Array.from({ length: 7 }, (_, i) => day(i));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-01-25T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Robert Adler');
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shift_offers', 'zt_shifts', 'zt_absences', 'zt_mail_log', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await b.db.query(`update zt_users set active = false where role = 'employee'`);
});

it('a gate around the clock is filled within the law and the contracts, and nobody is told yet', async () => {
  for (const name of ['Anna', 'Bert', 'Cem', 'Dana']) await person(name, 2880, { readinessWeekMinutes: 2880 });
  await person('Fallweise', 0);
  // whoever leads is only planned when ticked
  expect((await who()).filter((p) => !p.chosen).map((p) => p.name)).toEqual(['Robert Adler']);
  await open(all, '06:00', '18:00', { breakMinutes: 30 });
  await open(all, '18:00', '06:00', { breakMinutes: 30 });
  expect((await fill()).every((x) => x.userId)).toBe(true);
  const shifts = await plan();
  expect(shifts).toHaveLength(14);
  expect(new Set(shifts.map((x) => x.status))).toEqual(new Set(['draft']));
  const count = (name: string) => shifts.filter((x) => x.name === name).length;
  expect(['Anna', 'Bert', 'Cem', 'Dana'].map(count).sort()).toEqual([3, 3, 4, 4]);
  // days and nights do not take turns
  for (const name of ['Anna', 'Bert', 'Cem', 'Dana']) expect(new Set(shifts.filter((x) => x.name === name).map((x) => x.start_time)).size, name).toBe(1);
  expect((await checkWeek(b.db, await b.session(boss), MON)).flatMap((c) => c.violations).filter((v) => v.severity === 'error')).toEqual([]);
  expect((await b.db.query(`select 1 from zt_mail_log`)).rows).toEqual([]);
});
it('three objects around the clock: all shifts are filled, and nobody is left without one', async () => {
  await b.db.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || '{"weekendWork":true}'::jsonb where id = $1`, [b.orgId]);
  for (let i = 0; i < 13; i++) await person(`Wache ${String(i).padStart(2, '0')}`, 2880, { readinessWeekMinutes: 2880 });
  for (const code of ['NORD', 'OST', 'SUED']) {
    const projectId = (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name) values ($1,$2,$2) returning id`, [b.orgId, code])).rows[0].id;
    for (const [start, end] of [['06:00', '18:00'], ['18:00', '06:00']]) await open(all, start, end, { breakMinutes: 30, projectId });
  }
  expect((await fill()).filter((x) => !x.userId)).toEqual([]);
  const shifts = await plan();
  const counts = Object.values(Object.groupBy(shifts, (x) => x.name)).map((x) => x!.length);
  expect(counts).toHaveLength(13);
  expect(Math.min(...counts)).toBeGreaterThan(1);
  expect((await checkWeek(b.db, await b.session(boss), MON)).flatMap((c) => c.violations)).toEqual([]);
  await b.db.query(`update zt_orgs set settings = settings - 'weekendWork' where id = $1`, [b.orgId]);
}, 30000);
it('stops at the hours of the contract, and days off count', async () => {
  const eva = await person('Eva', 2310);
  const tom = await person('Tom', 2310);
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation',$3,$4,'approved')`, [b.orgId, tom, day(0), day(2)]);
  await open(all.slice(0, 5), '08:00', '16:30', { breakMinutes: 30, count: 2 });
  const done = await fill();
  // five shifts of eight hours are an hour and a half more than 38.5 and come nearest; Tom has two days left
  expect([eva, tom].map((id) => done.filter((x) => x.userId === id).length)).toEqual([5, 2]);
  expect(done.filter((x) => !x.userId).map((x) => x.why)).toEqual(['nobody', 'nobody', 'nobody']);
  await open([day(5)], '08:00', '16:30', { breakMinutes: 30 });
  expect((await fill()).at(-1)).toMatchObject({ userId: null, why: 'hours' });
});
it('part-time people do not get extra hours that cost a surcharge', async () => {
  const pia = await person('Pia', 1200);
  await open(all.slice(0, 4), '08:00', '16:30', { breakMinutes: 30 });
  const done = await fill();
  expect(done.map((x) => x.userId ?? x.why)).toEqual([pia, pia, 'hours', 'hours']);
});
it('fixed days of the contract stay: nobody gets a shift on a day off, unless they wish for it or had one lately', async () => {
  const doris = await person('Doris', 1500, { targetMode: 'contract', workDays: [1, 2, 3, 4] });
  await open([day(0), day(4)], '08:00', '14:30', { breakMinutes: 30 });
  expect((await fill()).map((x) => x.userId ?? x.why)).toEqual([doris, 'days']);
  // who works without a roster is not chosen by itself once there is one
  const only = async (d: string) => {
    for (const x of (await waiting()).filter((k) => k.date === d)) return (await post({ action: 'fill', id: x.id, userIds: [doris] })).body;
  };
  expect(await only(day(4))).toMatchObject({ userId: null, why: 'days' });
  await b.db.query(`insert into zt_availability (org_id, user_id, kind, date_from, date_to) values ($1,$2,'yes',$3,$3)`, [b.orgId, doris, day(4)]);
  expect(await only(day(4))).toMatchObject({ userId: doris });
  // a Saturday that comes up every few weeks is no day off
  await open([day(5)], '08:00', '12:00');
  expect(await only(day(5))).toMatchObject({ userId: null, why: 'days' });
  await post({ action: 'upsert', shift: { userId: doris, date: day(-9), start: '08:00', end: '12:00', breakMinutes: 0, location: 'office' } });
  expect(await only(day(5))).toMatchObject({ userId: doris });
});
it('whoever has fewer days in the week gets their share on those', async () => {
  const clara = await person('Clara', 2400);
  const doris = await person('Doris', 1500, { targetMode: 'contract', workDays: [1, 2, 3, 4] });
  await open(all.slice(0, 5), '08:00', '18:00', { breakMinutes: 30 });
  expect((await fill()).map((x) => x.userId)).toEqual([clara, doris, clara, doris, clara]);
});
it('goes by wishes, and says when it only works against one', async () => {
  const eva = await person('Eva', 1200);
  const tom = await person('Tom', 1200);
  await b.db.query(`insert into zt_availability (org_id, user_id, kind, date_from, date_to) values ($1,$2,'yes',$3,$3), ($1,$2,'no',$4,$4)`, [b.orgId, tom, day(1), day(2)]);
  await open([day(1)], '08:00', '12:00');
  await open([day(2)], '08:00', '12:00');
  expect((await fill()).map((x) => x.userId)).toEqual([tom, eva]);
  // with Eva away only Tom is left, who would rather not
  await open([day(2)], '13:00', '17:00');
  await b.db.query(`update zt_users set active = false where id = $1`, [eva]);
  expect((await fill()).at(-1)).toMatchObject({ userId: null, why: 'ask' });
});
it('takes all of it back with one click, but nothing that somebody has changed since', async () => {
  const eva = await person('Eva', 2310);
  await open([day(0), day(1)], '08:00', '16:00');
  const done = await fill();
  expect(done.map((x) => x.userId)).toEqual([eva, eva]);
  await b.db.query(`update zt_shifts set status = 'published' where id = $1`, [done[0].id]);
  expect((await post({ action: 'unfill', shifts: done.map(({ id, userId, departmentId }) => ({ id, userId, departmentId })) })).body).toEqual({ count: 1 });
  expect((await waiting()).map((x) => x.id)).toEqual([done[1].id]);
});
it('the department decides who comes into question, and is still known after taking it back', async () => {
  const dep = async (name: string) => (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,$2) returning id`, [b.orgId, name])).rows[0].id;
  const [bar, kitchen] = [await dep('Bar'), await dep('Küche')];
  const eva = await person('Eva', 2310);
  const tom = await person('Tom', 2310);
  await b.db.query(`update zt_users set department_id = case when id = $1 then $2::uuid else $3::uuid end where id in ($1, $4)`, [eva, bar, kitchen, tom]);
  await open([day(0)], '08:00', '12:00', { departmentId: kitchen });
  const [x] = await fill();
  expect(x).toMatchObject({ userId: tom, departmentId: kitchen });
  await post({ action: 'unfill', shifts: [{ id: x.id, userId: tom, departmentId: kitchen }] });
  expect((await waiting())[0]).toMatchObject({ id: x.id, departmentId: kitchen });
});
it('whoever steps in everywhere is planned for every department; somebody without one is not', async () => {
  const dep = async (name: string) => (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,$2) returning id`, [b.orgId, name])).rows[0].id;
  const [north, south] = [await dep('Nord'), await dep('Süd')];
  const nora = await person('Nora', 960);
  const sam = await person('Sam', 960);
  // first in the alphabet, which would decide otherwise
  const jumper = await person('Abel', 2400, { anyDepartment: true });
  const unknown = await person('Aaron', 2400);
  await b.db.query(`update zt_users set department_id = case when id = $1 then $2::uuid else $3::uuid end where id in ($1, $4)`, [nora, north, south, sam]);
  for (const d of [north, south]) await open([0, 1, 2, 3, 4].map(day), '08:00', '16:00', { departmentId: d });
  const done = await fill();
  const by = (id: string | null) => done.filter((x) => x.userId === id);
  expect([by(nora), by(sam), by(jumper), by(unknown), by(null)].map((x) => x.length)).toEqual([2, 2, 5, 0, 1]);
  expect(by(nora).every((x) => x.departmentId === north) && by(sam).every((x) => x.departmentId === south)).toBe(true);
  // the shift still counts for the place it was planned for
  const { rows } = await b.db.query<{ department_id: string | null }>(`select department_id from zt_shifts where user_id = $1`, [jumper]);
  expect(rows.every((r) => r.department_id === north || r.department_id === south)).toBe(true);
});
it('whoever steps in everywhere takes nothing from a department that can do its week alone', async () => {
  const { rows } = await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1, 'West') returning id`, [b.orgId]);
  const wilma = await person('Wilma', 960);
  const jumper = await person('Abel', 2400, { anyDepartment: true });
  await b.db.query(`update zt_users set department_id = $2 where id = $1`, [wilma, rows[0].id]);
  await open([0, 1, 2].map(day), '08:00', '16:00', { departmentId: rows[0].id });
  expect((await fill()).map((x) => x.userId)).toEqual([jumper, wilma, wilma]);
});
it('five whole days are a week of 38.5 hours, and nobody is taken from the department that needs them', async () => {
  const dep = async (name: string) => (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,$2) returning id`, [b.orgId, name])).rows[0].id;
  const [main, hill] = [await dep('Hauptplatz'), await dep('Hügel')];
  const into = (id: string, department: string | null) => b.db.query(`update zt_users set department_id = $2 where id = $1`, [id, department]);
  const nora = await person('Nora', 2310);
  const abel = await person('Abel', 2310, { anyDepartment: true });
  await into(nora, main);
  const week = [0, 1, 2, 3, 4].map(day);
  const of = async (department: string) => (await b.db.query<{ n: number }>(`select count(*)::int as n from zt_shifts where department_id = $1 and user_id is null and deleted_at is null`, [department])).rows[0].n;
  for (const home of [null, hill]) {
    await b.db.query(`delete from zt_shifts`);
    await into(abel, home);
    for (const d of [main, hill]) await open(week, '08:00', '16:00', { departmentId: d });
    expect((await fill()).map((x) => [x.userId, x.departmentId]).filter(([u, d]) => u !== (d === main ? nora : abel))).toEqual([]);
  }
  // Nora has half the hours now: what is open at home goes first, at the other place some stay open
  await b.db.query(`delete from zt_shifts`);
  await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1200}' where id = $1`, [nora]);
  await open(week, '07:00', '15:00', { departmentId: main });
  await open(week, '08:00', '16:00', { departmentId: hill });
  await fill();
  expect([await of(hill), await of(main)]).toEqual([0, 3]);
  // nothing open at home: then the other place gets help
  await b.db.query(`delete from zt_shifts`);
  await open(week, '07:00', '15:00', { departmentId: main });
  await fill();
  expect(await of(main)).toBe(0);
});
it('leaves alone what somebody was asked for, and whoever was not chosen', async () => {
  const eva = await person('Eva', 2310);
  const tom = await person('Tom', 2310);
  await open([day(0), day(1)], '08:00', '12:00');
  const [first, second] = await waiting();
  const seen = (await post({ action: 'candidates', id: first.id })).body.seen;
  await post({ action: 'ask', id: first.id, userIds: [eva], seen });
  expect((await post({ action: 'fill', id: first.id, userIds: [eva, tom] })).body).toEqual({ userId: null, why: 'asked' });
  expect((await post({ action: 'fill', id: second.id, userIds: [tom] })).body).toMatchObject({ userId: tom });
});
it('of several that are the same it leaves as many as people were asked for', async () => {
  const [eva, tom, uli] = [await person('Eva', 2400), await person('Tom', 2400), await person('Uli', 2400)];
  await post({ action: 'open', shift: { date: day(1), start: '10:00', end: '16:00', breakMinutes: 30, location: 'office', count: 2 } });
  const [first, second] = await waiting();
  await post({ action: 'ask', id: second.id, userIds: [eva], seen: (await post({ action: 'candidates', id: second.id })).body.seen });
  expect((await post({ action: 'fill', id: second.id, userIds: [tom, uli] })).body).toMatchObject({ userId: expect.any(String) });
  // the question is about the other one now
  expect((await post({ action: 'fill', id: first.id, userIds: [tom, uli] })).body).toEqual({ userId: null, why: 'asked' });
});
it('says who has how many hours left; whoever works without a roster is not chosen', async () => {
  const rostered = await person('Rita', 2400);
  const office = await b.addUser('employee', 'Otto', { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5] });
  const shop = await b.addUser('employee', 'Sara', { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5] });
  await person('Fallweise', 0);
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,'2027-01-26','08:00','16:00',0,'office','published'), ($1,$2,$3,'08:00','16:00',0,'office','published')`, [b.orgId, shop, day(0)]);
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation',$3,$4,'approved')`, [b.orgId, rostered, day(0), day(0)]);
  const people = (await who()).filter((p) => [rostered, office, shop].includes(p.userId));
  expect(people.map((p) => [p.name, p.left, p.chosen])).toEqual([['Otto', 2400, false], ['Rita', 1920, true], ['Sara', 1920, true]]);
  expect((await who()).some((p) => p.name === 'Fallweise')).toBe(false);
});
it('nobody fills or opens the shifts of another team', async () => {
  const lead = await b.addUser('manager', 'Lena Leitung');
  const eva = await person('Eva', 2310);
  await open([day(0)], '08:00', '12:00');
  const [x] = await waiting();
  const as = async (body: object) => {
    await b.as(lead);
    return b.call(shiftsApi.POST, { body: body as Record<string, unknown> });
  };
  // Eva is not in their team
  expect((await as({ action: 'fill', id: x.id, userIds: [eva] })).body).toEqual({ userId: null, why: 'nobody' });
  expect((await post({ action: 'fill', id: x.id, userIds: [eva] })).body).toMatchObject({ userId: eva });
  expect((await as({ action: 'unfill', shifts: [{ id: x.id, userId: eva, departmentId: null }] })).status).toBe(403);
  expect(await plan()).toHaveLength(1);
});
