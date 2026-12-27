import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as absenceById from '@/app/api/absences/[id]/route';
import * as shifts from '@/app/api/admin/shifts/route';
import * as entries from '@/app/api/entries/route';
import * as entryById from '@/app/api/entries/[id]/route';
import * as periods from '@/app/api/periods/route';
import * as adopt from '@/app/api/plan/adopt/route';
import * as timer from '@/app/api/timer/route';
import { toISODate } from '@/domain/time';
import { evaluateUserMonth } from '@/lib/period';
import { clockBlocksMonth } from '@/lib/periods';
import { autoAdoptPlans } from '@/lib/roster';

let b: Bench;
let admin: string;
let manager: string;
beforeAll(async () => {
  b = await createBench();
  admin = await b.addUser('admin', 'Manu Admin');
  manager = await b.addUser('manager', 'Nina Leitung');
});
afterAll(async () => {
  await b.close();
});

const period = (body: Record<string, unknown>) => b.call(periods.POST, { body });
async function approve(userId: string, year: number, month: number) {
  await b.as(admin);
  const r = await period({ action: 'approve', gapsSeen: true, year, month, userId });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}
async function clock(userId: string, startedAt: string) {
  await b.db.query(`insert into zt_timers (user_id, org_id, started_at, type, location) values ($1,$2,$3,'work','office')`, [userId, b.orgId, startedAt]);
}
const entryCount = async (userId: string) => (await b.db.query<{ n: number }>(`select count(*)::int as n from zt_time_entries where user_id = $1 and deleted_at is null`, [userId])).rows[0].n;
async function shift(userId: string, date: string, status = 'published', start = '08:00', end = '12:00') {
  return (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,$3,$4,$5,0,'office',$6,$7) returning id`, [b.orgId, userId, date, start, end, status, manager])).rows[0].id;
}

describe('running clock', () => {
  it('a month cannot be submitted or approved while a clock from it is running', async () => {
    const u = await b.addUser('employee', 'Uwe Uhr', { startDate: '2026-10-01' }, manager);
    await clock(u, '2026-10-31T21:30:00Z');
    await b.as(manager);
    for (const action of ['submit', 'approve']) {
      for (const month of [10, 11]) {
        const r = await period({ action, year: 2026, month, userId: u });
        expect(r.status).toBe(409);
        expect(r.body.error).toContain('31.10.2026, 22:30');
      }
    }
    // a clock that started later does not concern the month
    await b.db.query(`update zt_timers set started_at = '2026-11-02T08:00:00Z' where user_id = $1`, [u]);
    expect((await period({ action: 'approve', gapsSeen: true, year: 2026, month: 10, userId: u })).status).toBe(200);
  });

  it('stopping into an approved month books nothing and keeps the clock', async () => {
    const u = await b.addUser('employee', 'Tim Uhr', { startDate: '2026-10-01' }, manager);
    await approve(u, 2026, 10);
    // clocks that were already running when the month was closed
    await clock(u, '2026-10-31T21:30:00Z');
    await b.as(u);
    const r = await b.call(timer.POST, { body: { action: 'stop' } });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('Oktober 2026');
    expect(await entryCount(u)).toBe(0);
    expect((await b.db.query(`select 1 from zt_timers where user_id = $1`, [u])).rows).toHaveLength(1);
    const { rows: current } = await b.db.query<{ y: number; m: number }>(`select extract(year from now() at time zone 'Europe/Vienna')::int as y, extract(month from now() at time zone 'Europe/Vienna')::int as m`);
    await b.db.query(`update zt_periods set year = $2, month = $3 where user_id = $1`, [u, current[0].y, current[0].m]);
    // no new clock either
    await b.call(timer.POST, { body: { action: 'discard' } });
    expect((await b.call(timer.POST, { body: { action: 'start' } })).status).toBe(409);
  });
});

it('a clock concerns the months up to the day it was started', () => {
  const clock = { started_at: '2026-10-31T23:30:00Z' }; // 1.11., 00:30 in Vienna
  expect(clockBlocksMonth(clock, 2026, 10, 'Europe/Vienna')).toBe(false);
  expect(clockBlocksMonth(clock, 2026, 11, 'Europe/Vienna')).toBe(true);
  expect(clockBlocksMonth(clock, 2026, 12, 'Europe/Vienna')).toBe(true);
  expect(clockBlocksMonth(null, 2026, 12, 'Europe/Vienna')).toBe(false);
});

describe('open absence requests', () => {
  const request = async (u: string, dateFrom: string, dateTo: string) => {
    await b.as(u);
    const r = await b.call(absences.POST, { body: { dateFrom, dateTo, type: 'vacation' } });
    expect(r.status).toBe(201);
    return r.body.absence.id as string;
  };
  const decide = (id: string, status: string) => b.call(absenceById.PATCH, { method: 'PATCH', params: { id }, body: { status, reason: 'x' } });
  const withdraw = (id: string) => b.call(absenceById.DELETE, { method: 'DELETE', params: { id } });

  it('have to be decided before the month is approved', async () => {
    const u = await b.addUser('employee', 'Paula Antrag', { startDate: '2026-10-01' }, manager);
    const id = await request(u, '2026-11-30', '2026-12-04');
    await b.as(manager);
    const r = await period({ action: 'approve', gapsSeen: true, year: 2026, month: 11, userId: u });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('30.11.2026');
    expect(r.body.error).toContain('4.12.2026');
    expect((await period({ action: 'approve', gapsSeen: true, year: 2026, month: 10, userId: u })).status).toBe(200); // not touched by the request
    expect((await decide(id, 'approved')).status).toBe(200);
    expect((await period({ action: 'approve', gapsSeen: true, year: 2026, month: 11, userId: u })).status).toBe(200);
  });

  it('can be rejected and withdrawn although the month is closed, but not approved', async () => {
    const u = await b.addUser('employee', 'Paula Offen', { startDate: '2026-10-01' }, manager);
    const ids = [await request(u, '2026-11-30', '2026-12-04'), await request(u, '2026-11-10', '2026-11-10')];
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, approved_at) values ($1,$2,2026,11,'approved', now())`, [b.orgId, u]);
    const figures = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 11)).summary;
    const before = await figures();
    await b.as(manager);
    expect((await decide(ids[0], 'approved')).status).toBe(409);
    expect((await decide(ids[0], 'rejected')).status).toBe(200);
    expect((await decide(ids[0], 'approved')).status).toBe(409);
    await b.as(u);
    expect((await withdraw(ids[1])).status).toBe(200);
    expect(await figures()).toEqual(before);
    // an approved absence is part of the closed month
    await b.db.query(`update zt_absences set status = 'approved' where id = $1`, [ids[0]]);
    await b.as(manager);
    expect((await decide(ids[0], 'rejected')).status).toBe(409);
    expect((await withdraw(ids[0])).status).toBe(409);
  });
});

describe('two calls at the same time', () => {
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600_000).toISOString();

  it('stopping a clock books once', async () => {
    const u = await b.addUser('employee', 'Dora Doppel', { startDate: '2026-12-01' }, manager);
    await clock(u, at(0.5));
    await b.as(u);
    const rs = await Promise.all([1, 2, 3].map(() => b.call(timer.POST, { body: { action: 'stop' } })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const first = (await b.db.query<{ n: number }>(`select count(*)::int as n from zt_audit_log where action = 'timer.stop' and entity_id = $1`, [u])).rows[0].n;
    expect(first).toBe(1);
  });

  it('starting a clock and ending a break count once', async () => {
    const u = await b.addUser('employee', 'Dora Start', { startDate: '2026-12-01' }, manager);
    await b.as(u);
    const rs = await Promise.all([1, 2].map(() => b.call(timer.POST, { body: { action: 'start' } })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    await b.db.query(`update zt_timers set started_at = $2, break_started_at = $3 where user_id = $1`, [u, at(3), at(1)]);
    const ends = await Promise.all([1, 2].map(() => b.call(timer.POST, { body: { action: 'break_end' } })));
    expect(ends.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await b.db.query<{ break_minutes: number }>(`select break_minutes from zt_timers where user_id = $1`, [u])).rows[0].break_minutes).toBe(60);
  });

  it('taking over the plan books every shift once', async () => {
    const day = toISODate(new Date(Date.now() - 86400_000), 'Europe/Vienna');
    const auto = await b.addUser('employee', 'Dora Auto', { startDate: '2026-01-01', autoAdoptPlan: true }, manager);
    const self = await b.addUser('employee', 'Dora Selbst', { startDate: '2026-01-01' }, manager);
    for (const u of [auto, self]) {
      await shift(u, day, 'published', '08:00', '12:00');
      await shift(u, day, 'published', '13:00', '17:00'); // a split day counts as two bookings
    }
    const runs = await Promise.all([autoAdoptPlans(b.db), autoAdoptPlans(b.db)]);
    expect(runs.map((r) => r.created).sort()).toEqual([0, 2]);
    expect(await entryCount(auto)).toBe(2);
    await b.as(self);
    const rs = await Promise.all([1, 2].map(() => b.call(adopt.POST, { body: { from: day, to: day } })));
    expect(rs.map((r) => r.body.created).sort()).toEqual([0, 2]);
    expect(await entryCount(self)).toBe(2);
  });

  it('a shift taken over once is not booked again after its booking was removed', async () => {
    const day = toISODate(new Date(Date.now() - 86400_000), 'Europe/Vienna');
    const u = await b.addUser('employee', 'Dora Weg', { startDate: '2026-01-01' }, manager);
    await shift(u, day);
    await b.as(u);
    expect((await b.call(adopt.POST, { body: { from: day, to: day } })).body.created).toBe(1);
    await b.db.query(`update zt_time_entries set deleted_at = now() where user_id = $1`, [u]);
    expect((await b.call(adopt.POST, { body: { from: day, to: day } })).body.created).toBe(0);
  });

  it('changing and deleting a booking: the second call sees the first', async () => {
    const u = await b.addUser('employee', 'Dora Aendert', { startDate: '2026-10-01' }, manager);
    const id = await b.entry(u, '2026-11-05', '08:00', '12:00');
    await b.as(u);
    const patch = (body: Record<string, unknown>) => b.call(entryById.PATCH, { method: 'PATCH', params: { id }, body });
    await Promise.all([patch({ note: 'erste' }), patch({ location: 'remote' })]);
    expect((await b.db.query(`select note, location from zt_time_entries where id = $1`, [id])).rows[0]).toEqual({ note: 'erste', location: 'remote' });
    const [gone, late] = await Promise.all([b.call(entryById.DELETE, { method: 'DELETE', params: { id } }), patch({ note: 'zu spät' })]);
    // whichever comes first: a change is either made before the deletion or refused, never made to what is gone
    const made = late.status === 200;
    expect([gone.status, late.status]).toEqual([200, made ? 200 : 404]);
    const { rows: log } = await b.db.query<{ action: string }>(`select action from zt_audit_log where entity_id = $1 and action like 'entry.%' order by id`, [id]);
    expect(log.filter((x) => x.action === 'entry.update')).toHaveLength(made ? 3 : 2);
    expect(log.at(-1)!.action).toBe('entry.delete');
    expect((await b.db.query(`select note, deleted_at is not null as gone from zt_time_entries where id = $1`, [id])).rows[0]).toEqual({ note: made ? 'zu spät' : 'erste', gone: true });
    expect((await patch({ note: 'viel zu spät' })).status).toBe(404);
  });

  it('copying a week creates every shift once', async () => {
    const u = await b.addUser('employee', 'Dora Woche', { startDate: '2026-10-01' }, manager);
    await shift(u, '2026-11-09');
    await b.as(manager);
    const copy = () => b.call(shifts.POST, { body: { action: 'copy', fromMonday: '2026-11-09', toMonday: '2026-11-16', userIds: [u] } });
    const rs = await Promise.all([copy(), copy()]);
    expect(rs.map((r) => r.body.copied).sort()).toEqual([0, 1]);
  });
});

describe('entries', () => {
  it('cannot be created in, moved into, moved out of or deleted from an approved month', async () => {
    const u = await b.addUser('employee', 'Ella Eintrag', { startDate: '2026-10-01' }, manager);
    const oct = await b.entry(u, '2026-10-05', '08:00', '12:00');
    const nov = await b.entry(u, '2026-11-05', '08:00', '12:00');
    await approve(u, 2026, 10);
    for (const who of [u, manager, admin]) {
      await b.as(who);
      expect((await b.call(entries.POST, { body: { userId: who === u ? undefined : u, date: '2026-10-06', start: '08:00', end: '12:00' } })).status).toBe(409);
      expect((await b.call(entryById.PATCH, { method: 'PATCH', params: { id: oct }, body: { date: '2026-11-06' } })).status).toBe(409);
      expect((await b.call(entryById.PATCH, { method: 'PATCH', params: { id: nov }, body: { date: '2026-10-06' } })).status).toBe(409);
      expect((await b.call(entryById.DELETE, { method: 'DELETE', params: { id: oct } })).status).toBe(409);
    }
    expect(await entryCount(u)).toBe(2);
  });
});

describe('shifts', () => {
  const post = (body: Record<string, unknown>) => b.call(shifts.POST, { body });
  const input = (userId: string, date: string, id?: string) => ({ action: 'upsert', shift: { id, userId, date, start: '08:00', end: '12:00', breakMinutes: 0, location: 'office', projectId: null, note: null } });

  it('of an approved month cannot be created, moved or deleted', async () => {
    const u = await b.addUser('employee', 'Sarah Schicht', { startDate: '2026-10-01', targetMode: 'plan' }, manager);
    const oct = await shift(u, '2026-10-06');
    const nov = await shift(u, '2026-11-10');
    await approve(u, 2026, 10);
    const target = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 10)).summary.targetMinutes;
    const before = await target();
    await b.as(manager);
    expect((await post(input(u, '2026-10-07'))).status).toBe(409);
    expect((await post(input(u, '2026-10-07', oct))).status).toBe(409);
    expect((await post(input(u, '2026-11-11', oct))).status).toBe(409);
    expect((await post(input(u, '2026-10-07', nov))).status).toBe(409);
    expect((await post({ action: 'delete', id: oct })).status).toBe(409);
    expect((await b.db.query<{ n: number }>(`select count(*)::int as n from zt_shifts where user_id = $1 and deleted_at is null and status = 'published'`, [u])).rows[0].n).toBe(2);
    expect(await target()).toBe(before);
    expect((await post(input(u, '2026-11-11', nov))).status).toBe(200);
  });

  it('copying and publishing a week leaves closed months out and says so', async () => {
    const a = await b.addUser('employee', 'Alma Zu', { startDate: '2026-10-01', targetMode: 'plan' }, manager);
    const c = await b.addUser('employee', 'Cem Offen', { startDate: '2026-10-01' }, manager);
    for (const u of [a, c]) await shift(u, '2026-09-14');
    await approve(a, 2026, 10);
    await b.as(manager);
    const copy = await post({ action: 'copy', fromMonday: '2026-09-14', toMonday: '2026-10-12' });
    expect(copy.body).toMatchObject({ copied: 1, locked: 1 });
    const draft = await shift(a, '2026-10-13', 'draft');
    const pub = await post({ action: 'publish', monday: '2026-10-12', notify: false });
    expect(pub.body).toMatchObject({ published: 1, locked: 1 });
    expect((await b.db.query<{ status: string }>(`select status from zt_shifts where id = $1`, [draft])).rows[0].status).toBe('draft');
    // nothing left but closed months: refused
    expect((await post({ action: 'copy', fromMonday: '2026-09-14', toMonday: '2026-10-19', userIds: [a] })).status).toBe(409);
    expect((await post({ action: 'publish', monday: '2026-10-12', notify: false })).status).toBe(409);
  });

  it('are not turned into bookings of an approved month', async () => {
    const u = await b.addUser('employee', 'Paul Plan', { startDate: '2026-10-01', autoAdoptPlan: true }, manager);
    await shift(u, '2026-10-29');
    await shift(u, '2026-11-02');
    await approve(u, 2026, 10);
    await b.as(manager);
    expect((await b.call(adopt.POST, { body: { userId: u, from: '2026-10-29', to: '2026-11-02' } })).status).toBe(409);
    expect(await entryCount(u)).toBe(0);
    await b.db.query(`update zt_shifts set date = (now() at time zone 'Europe/Vienna')::date - 1 where user_id = $1 and date = '2026-11-02'`, [u]);
    const y = new Date(Date.now() - 86400_000);
    const day = toISODate(y, 'Europe/Vienna');
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,$3,$4,'submitted') on conflict (org_id, user_id, year, month) do update set status = 'submitted'`, [b.orgId, u, Number(day.slice(0, 4)), Number(day.slice(5, 7))]);
    expect((await autoAdoptPlans(b.db)).created).toBe(0);
    await b.db.query(`update zt_periods set status = 'open' where user_id = $1`, [u]);
    expect((await autoAdoptPlans(b.db)).created).toBe(1);
  });
});

describe('reopening', () => {
  it('names the later closed months beforehand and is refused for open months', async () => {
    const u = await b.addUser('employee', 'Rosa Offen', { startDate: '2026-09-01' }, manager);
    await approve(u, 2026, 9);
    await approve(u, 2026, 10);
    const ask = (m: number) => b.call(periods.GET, { url: `/api/periods?userId=${u}&year=2026&month=${m}` });
    expect((await ask(9)).body).toEqual({ laterClosed: ['Oktober 2026'], sharedWeek: { month: 'Oktober 2026', from: '2026-09-28', to: '2026-10-04' } });
    expect((await ask(10)).body).toEqual({ laterClosed: [] });
    expect((await period({ action: 'reopen', userId: u, year: 2026, month: 10, reason: 'x' })).status).toBe(200);
    expect((await period({ action: 'reopen', userId: u, year: 2026, month: 10, reason: 'x' })).status).toBe(409);
    await b.as(u);
    expect((await ask(9)).status).toBe(401);
  });
});
