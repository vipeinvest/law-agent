import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as days from '@/app/api/entries/days/route';
import { lastTimes } from '@/lib/fill-days';

let b: Bench;
let nina: string;
let max: string;
beforeAll(async () => {
  b = await createBench();
  nina = await b.addUser('manager', 'Nina Lead');
  max = await b.addUser('employee', 'Max Muster', {}, nina);
});
afterAll(async () => b.close());
beforeEach(async () => {
  for (const t of ['zt_time_entries', 'zt_periods', 'zt_audit_log', 'zt_absences']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.as(max);
});

const line = (date: string, start = '08:00', end = '16:30', breakMinutes = 30) => ({ date, start, end, breakMinutes });
const send = (list: object[], more: object = {}) => b.call(days.POST, { body: { location: 'office', days: list, ...more } });
const stored = async () => (await b.db.query<{ date: string; break_minutes: number; duration_minutes: number | null; created_by: string }>(`select date::text as date, break_minutes, duration_minutes, created_by from zt_time_entries where org_id = $1 and deleted_at is null order by date`, [b.orgId])).rows;

describe('several days in one go', () => {
  it('books each day once with its own trace, also with a duration only', async () => {
    const r = await send([line('2026-11-04'), line('2026-11-03', '22:00', '06:00'), { date: '2026-11-05', durationMinutes: 300 }]);
    expect([r.status, r.body]).toEqual([201, { created: 3 }]);
    expect((await stored()).map((e) => [e.date, e.break_minutes, e.duration_minutes])).toEqual([['2026-11-03', 30, null], ['2026-11-04', 30, null], ['2026-11-05', 0, 300]]);
    expect((await b.db.query(`select 1 from zt_audit_log where org_id = $1 and action = 'entry.create'`, [b.orgId])).rows).toHaveLength(3);
  });

  it('is all or nothing: a day that has a booking by now, a closed month, a day to come, an incomplete line', async () => {
    const list = [line('2026-11-03'), line('2026-11-04')];
    expect((await send(list)).status).toBe(201);
    const again = await send([...list, line('2026-11-05')]);
    expect([again.status, again.body.error]).toEqual([409, 'Schon eingetragen: 3.11.2026, 4.11.2026. Bitte die Seite neu laden.']);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, submitted_at) values ($1,$2,2026,10,'submitted',now())`, [b.orgId, max]);
    expect((await send([line('2026-10-30'), line('2026-11-06')])).status).toBe(409);
    expect((await send([line('2026-11-06'), line('2099-01-05')])).status).toBe(400);
    expect((await send([line('2026-11-06'), { date: '2026-11-09', start: '08:00', end: null }])).status).toBe(400);
    expect((await send([line('2026-11-06'), line('2026-11-06')])).status).toBe(400);
    expect((await send([])).status).toBe(400);
    expect(await stored()).toHaveLength(2);
  });

  it('stops at a day with an absence by now, half a day off is fine', async () => {
    const away = (date: string, half: boolean) => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, half_day) values ($1,$2,$3,$3,'sick','approved',$4)`, [b.orgId, max, date, half]);
    await away('2026-11-04', false);
    await away('2026-11-05', true);
    expect((await send([line('2026-11-03'), line('2026-11-04')])).status).toBe(409);
    expect(await stored()).toEqual([]);
    expect((await send([line('2026-11-05', '08:00', '12:00', 0)])).status).toBe(201);
  });

  it('two taps at once book once', async () => {
    const r = await Promise.all([send([line('2026-11-03')]), send([line('2026-11-03')])]);
    expect(r.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await stored()).toHaveLength(1);
  });

  it('a manager enters a paper sheet for the team; the trace says who', async () => {
    await b.as(nina);
    expect((await send([line('2026-11-03')], { userId: max })).status).toBe(201);
    expect((await stored())[0].created_by).toBe(nina);
  });
});

it('offers what was booked on the same weekday the last time, not older than four weeks and not where there were two shifts', async () => {
  await b.entry(max, '2026-11-02', '07:00', '15:00', 30); // Monday
  await b.entry(max, '2026-11-09', '09:00', '17:30', 45);
  await b.entry(max, '2026-11-10', '08:00', '12:00', 0);
  await b.entry(max, '2026-11-10', '14:00', '18:00', 0);
  await b.entry(max, '2026-10-14', '08:00', '16:00', 30); // Wednesday, five weeks before
  await b.entry(max, '2026-11-12', '08:00', '08:00', 0); // on and off within a minute
  await b.db.query(`update zt_time_entries set end_at = start_at + interval '20 seconds' where date = '2026-11-12'`);
  const last = await lastTimes(b.db, await b.org(), max, ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-23']);
  const monday = { start: '09:00', end: '17:30', breakMinutes: 45, durationMinutes: null };
  expect(last).toEqual({ '2026-11-16': monday, '2026-11-23': monday });
});
