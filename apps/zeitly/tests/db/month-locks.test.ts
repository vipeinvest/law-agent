import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shifts from '@/app/api/admin/shifts/route';
import * as entries from '@/app/api/entries/route';
import * as entryById from '@/app/api/entries/[id]/route';
import * as periods from '@/app/api/periods/route';
import * as adopt from '@/app/api/plan/adopt/route';
import * as timer from '@/app/api/timer/route';
import { toISODate } from '@/domain/time';
import { evaluateUserMonth } from '@/lib/period';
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
  const r = await period({ action: 'approve', year, month, userId });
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
    expect((await period({ action: 'approve', year: 2026, month: 10, userId: u })).status).toBe(200);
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
    // the second day counts as well
    await b.db.query(`update zt_periods set year = $2, month = $3 where user_id = $1`, [u, Number(toISODate(new Date(), 'Europe/Vienna').slice(0, 4)), Number(toISODate(new Date(), 'Europe/Vienna').slice(5, 7))]);
    expect((await b.call(timer.POST, { body: { action: 'stop' } })).status).toBe(409);
    // no new clock either
    await b.call(timer.POST, { body: { action: 'discard' } });
    expect((await b.call(timer.POST, { body: { action: 'start' } })).status).toBe(409);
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
    expect(copy.body).toEqual({ copied: 1, locked: 1 });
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
    expect((await ask(9)).body).toEqual({ laterClosed: ['Oktober 2026'] });
    expect((await ask(10)).body).toEqual({ laterClosed: [] });
    expect((await period({ action: 'reopen', userId: u, year: 2026, month: 10, reason: 'x' })).status).toBe(200);
    expect((await period({ action: 'reopen', userId: u, year: 2026, month: 10, reason: 'x' })).status).toBe(409);
    await b.as(u);
    expect((await ask(9)).status).toBe(401);
  });
});
