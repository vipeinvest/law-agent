import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as entries from '@/app/api/entries/route';
import * as entry from '@/app/api/entries/[id]/route';
import * as timer from '@/app/api/timer/route';
import { evaluateUserMonth } from '@/lib/period';
import { addDays, localDateTimeToInstant, toISODate } from '@/domain/time';

let b: Bench;
let u: string;
const today = toISODate(new Date(), 'Europe/Vienna');
const at = (date: string, time: string) => localDateTimeToInstant(date, time, 'Europe/Vienna');
const rows = async () => (await b.db.query(`select date, start_at, end_at, break_minutes from zt_time_entries where user_id = $1 and deleted_at is null order by start_at`, [u])).rows;
const press = (body: object) => b.call(timer.POST, { body });
const running = (startedAt: string, breaks = 0) => b.db.query(`insert into zt_timers (user_id, org_id, started_at, break_minutes) values ($1,$2,$3,$4)`, [u, b.orgId, startedAt, breaks]);

beforeAll(async () => {
  b = await createBench();
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  u = await b.addUser('employee', 'Tobias Nacht', { startDate: '2026-01-01' });
  await b.as(u);
});

describe('a clock over midnight', () => {
  const night = addDays(today, -2);
  it('is one booking on the day it was started and breaks no rule', async () => {
    await running(at(night, '22:00'), 30);
    expect((await press({ action: 'stop', endedAt: at(addDays(night, 1), '06:30') })).status).toBe(200);
    expect(await rows()).toEqual([{ date: night, start_at: at(night, '22:00'), end_at: at(addDays(night, 1), '06:30'), break_minutes: 30 }]);
    const { summary } = await evaluateUserMonth(b.db, await b.org(), await b.user(u), Number(night.slice(0, 4)), Number(night.slice(5, 7)));
    expect(summary.workedMinutes).toBe(480);
    expect(summary.violations.filter((v) => v.severity === 'error')).toEqual([]);
  });
  it('a forgotten clock is not booked; the end the person names is', async () => {
    const day = addDays(today, -4);
    await running(at(day, '08:00'), 30);
    const r = await press({ action: 'stop', clientId: crypto.randomUUID() });
    expect([r.status, r.body.details?.code]).toEqual([409, 'clock_too_long']);
    expect(await rows()).toEqual([]);
    // it is older than what a device may send late, which does not matter for an end that was typed in
    expect((await press({ action: 'stop', at: new Date().toISOString(), endedAt: at(day, '16:30'), clientId: crypto.randomUUID() })).status).toBe(200);
    expect(await rows()).toEqual([{ date: day, start_at: at(day, '08:00'), end_at: at(day, '16:30'), break_minutes: 30 }]);
  });
  it('a break that was not clocked is added to a forgotten clock, on top of the clocked ones', async () => {
    const day = addDays(today, -4);
    await running(at(day, '08:00'));
    expect((await press({ action: 'stop', endedAt: at(day, '16:30'), breakMinutes: 510 })).status).toBe(400);
    expect((await press({ action: 'stop', endedAt: at(day, '16:30'), breakMinutes: 30 })).status).toBe(200);
    await running(at(addDays(day, 1), '08:00'), 15);
    expect((await press({ action: 'stop', endedAt: at(addDays(day, 1), '16:30'), breakMinutes: 20 })).status).toBe(200);
    expect((await rows()).map((r) => r.break_minutes)).toEqual([30, 35]);
  });
  it('an end before the start or in the future is refused or cut to now', async () => {
    await running(new Date(Date.now() - 3600_000).toISOString());
    expect((await press({ action: 'stop', endedAt: new Date(Date.now() - 7200_000).toISOString() })).status).toBe(400);
    expect((await press({ action: 'stop', endedAt: new Date(Date.now() + 7200_000).toISOString() })).status).toBe(200);
    expect(new Date((await rows())[0].end_at as string).getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe('correcting a booking over midnight', () => {
  it('a new end is on the day the times say', async () => {
    const day = addDays(today, -3);
    const { rows: r } = await b.db.query<{ id: string }>(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at) values ($1,$2,$3,$4,$5) returning id`, [b.orgId, u, day, at(day, '14:00'), at(addDays(day, 1), '00:00')]);
    const patch = async (body: object) => {
      const res = await b.call(entry.PATCH, { method: 'PATCH', params: { id: r[0].id }, body });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (await rows())[0].end_at;
    };
    expect(await patch({ note: 'nur Notiz' })).toBe(at(addDays(day, 1), '00:00'));
    expect(await patch({ start: '14:00', end: '18:00' })).toBe(at(day, '18:00'));
    expect(await patch({ end: '02:00' })).toBe(at(addDays(day, 1), '02:00'));
    expect(await patch({ start: '15:00' })).toBe(at(addDays(day, 1), '02:00'));
  });
});

describe('the night when the clocks go back', () => {
  it('a day of on-call duty may last 25 hours, and a changed note leaves the times alone', async () => {
    const who = await b.addUser('employee', 'Olli Oktober');
    await b.as(who);
    const post = (body: object) => b.call(entries.POST, { body });
    const duty = await post({ date: '2026-10-24', start: '08:00', end: '08:00', endNextDay: true, type: 'oncall' });
    expect(duty.status).toBe(201);
    const { rows } = await b.db.query<{ id: string }>(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, source, created_by) values ($1,$2,'2026-10-24','2026-10-24T16:00:00Z','2026-10-25T00:30:00Z','timer',$2) returning id`, [b.orgId, who]);
    const change = async (body: object) => (await b.call(entry.PATCH, { method: 'PATCH', params: { id: rows[0].id }, body })).body.entry;
    expect(new Date((await change({ note: 'Inventur', start: '18:00', end: '02:30' })).end_at).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(new Date((await change({ end: '03:30', start: '18:00' })).end_at).toISOString()).toBe('2026-10-25T02:30:00.000Z');
  });
});
