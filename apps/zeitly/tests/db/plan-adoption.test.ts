import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absence from '@/app/api/absences/[id]/route';
import * as absences from '@/app/api/absences/route';
import * as entry from '@/app/api/entries/[id]/route';
import * as adopt from '@/app/api/plan/adopt/route';
import { autoAdoptPlans, planForDays } from '@/lib/roster';
import { addDays, toISODate } from '@/domain/time';

/** Days off and a running clock win over the plan: nobody gets hours for a shift that was not worked. */
let b: Bench;
let manager: string;
let u: string;
const today = toISODate(new Date(), 'Europe/Vienna');
const day = addDays(today, -1);

beforeAll(async () => {
  b = await createBench();
  manager = await b.addUser('manager', 'Nina Leitung');
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`update zt_users set employment = employment || '{"autoAdoptPlan":false}'`);
  u = await b.addUser('employee', 'Sarah Plan', { startDate: '2026-01-01', autoAdoptPlan: true }, manager);
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'08:00','12:00','published')`, [b.orgId, u, day]);
});
const entries = async () => (await b.db.query<{ id: string; source: string }>(`select id, source from zt_time_entries where user_id = $1 and deleted_at is null`, [u])).rows;
const absent = (more: object = {}, as = u) => b.as(as).then(() => b.call(absences.POST, { body: { dateFrom: day, dateTo: day, type: 'sick', ...more } }));
const take = () => b.as(u).then(() => b.call(adopt.POST, { body: { from: day, to: day } }));
const plan = async () => (await planForDays(b.db, await b.org(), u, day, day, []))[day][0];

describe('days off', () => {
  it('a sick day is not booked, neither at night nor by the button', async () => {
    expect((await absent()).status).toBe(201);
    expect((await autoAdoptPlans(b.db)).created).toBe(0);
    expect((await take()).body).toEqual({ created: 0, skipped: 1 });
    expect(await entries()).toEqual([]);
    expect(await plan()).toMatchObject({ adoptable: false, absent: true });
  });
  it('a half day off is left to the person', async () => {
    await absent({ type: 'vacation', halfDay: true, userId: u }, manager);
    expect((await autoAdoptPlans(b.db)).created).toBe(0);
    expect(await plan()).toMatchObject({ adoptable: true, absent: false });
    expect((await take()).body.created).toBe(1);
  });
  it('a request without a decision waits at night; a refused one does not count', async () => {
    const { id } = (await absent({ type: 'vacation' })).body.absence;
    expect((await autoAdoptPlans(b.db)).created).toBe(0);
    await b.as(manager);
    await b.call(absence.PATCH, { method: 'PATCH', params: { id }, body: { status: 'rejected', reason: 'x' } });
    expect((await autoAdoptPlans(b.db)).created).toBe(1);
  });
});

describe('a day off entered after the night run', () => {
  it('sick note: the automatic booking goes, the shift stays open, the audit log says why', async () => {
    expect((await autoAdoptPlans(b.db)).created).toBe(1);
    const [e] = await entries();
    const { id } = (await absent()).body.absence;
    expect(await entries()).toEqual([]);
    const { rows } = await b.db.query<{ after: unknown }>(`select after from zt_audit_log where action = 'plan.auto_withdraw' and entity_id = $1`, [e.id]);
    expect(rows[0].after).toMatchObject({ date: day, absenceId: id });
    // the sick note was a mistake: the next night books the shift again
    await b.as(manager);
    expect((await b.call(absence.DELETE, { method: 'DELETE', params: { id } })).status).toBe(200);
    expect((await autoAdoptPlans(b.db)).created).toBe(1);
  });
  it('vacation: the booking goes with the approval, not with the request', async () => {
    await autoAdoptPlans(b.db);
    const { id } = (await absent({ type: 'vacation' })).body.absence;
    expect(await entries()).toHaveLength(1);
    await b.as(manager);
    expect((await b.call(absence.PATCH, { method: 'PATCH', params: { id }, body: { status: 'approved' } })).status).toBe(200);
    expect(await entries()).toEqual([]);
  });
  it('bookings a person made or changed stay', async () => {
    await take();
    await absent();
    expect(await entries()).toHaveLength(1);
    const v = await b.addUser('employee', 'Vera Wort', { startDate: '2026-01-01', autoAdoptPlan: true }, manager);
    u = v;
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'08:00','12:00','published')`, [b.orgId, u, day]);
    await autoAdoptPlans(b.db);
    await b.as(u);
    expect((await b.call(entry.PATCH, { method: 'PATCH', params: { id: (await entries())[0].id }, body: { note: 'bis 11 Uhr' } })).status).toBe(200);
    await absent();
    expect(await entries()).toHaveLength(1);
  });
  it('a half day leaves the booking for the person to correct', async () => {
    await autoAdoptPlans(b.db);
    await absent({ halfDay: true });
    expect(await entries()).toHaveLength(1);
  });
});

it('while the clock runs, the plan of that day is not offered and not booked', async () => {
  await b.db.query(`insert into zt_timers (user_id, org_id, started_at) values ($1,$2,$3)`, [u, b.orgId, `${day}T08:00:00Z`]);
  expect(await plan()).toMatchObject({ adoptable: false, absent: false });
  expect((await take()).body.created).toBe(0);
  expect((await autoAdoptPlans(b.db)).created).toBe(0);
  await b.db.query(`delete from zt_timers`);
  expect((await take()).body.created).toBe(1);
});
