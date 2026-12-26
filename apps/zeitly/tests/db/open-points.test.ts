import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as periods from '@/app/api/periods/route';
import * as clock from '@/app/api/admin/timer/route';
import { missingRuns } from '@/domain/open-points';
import { evaluateUserMonth } from '@/lib/period';
import { missingOf, olderOpenMonths, openRequests } from '@/lib/open-points';

/** What is missing in a month, who gets told, and which months can be approved in one go. */
let b: Bench;
let owner: string;
let manager: string;
let u: string;
let other: string;
const NOW = '2026-11-02T09:00:00Z'; // Monday
const period = (body: object) => b.call(periods.POST, { body: { year: 2026, month: 10, ...body } });
const workdays = Array.from({ length: 31 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`).filter((d) => ![0, 6].includes(new Date(d).getUTCDay()) && d !== '2026-10-26');
const work = async (id: string, days = workdays) => {
  for (const d of days) await b.entry(id, d, '08:00', '16:30', 30);
};
const absence = (id: string, from: string, to: string, status = 'approved') => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'vacation',$5)`, [b.orgId, id, from, to, status]);
const missing = async (id = u) => {
  const e = await evaluateUserMonth(b.db, await b.org(), await b.user(id), 2026, 10);
  const days = missingOf(e, await openRequests(b.db, b.orgId, 2026, 10));
  return { days, runs: missingRuns(e.summary.days, days).map((r) => `${r[0].slice(8)}-${r[r.length - 1].slice(8)}`) };
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
  manager = await b.addUser('manager', 'Nina Leitung', {}, owner);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  u = await b.addUser('employee', 'Lukas Lücke', {}, manager);
  other = await b.addUser('employee', 'Tobias Ganz', {}, manager);
  await b.db.query(`delete from zt_mail_log`);
});

describe('missing days', () => {
  it('lists workdays without booking or absence, joined over weekends and holidays', async () => {
    await work(u, workdays.filter((d) => d < '2026-10-08' || d === '2026-10-20'));
    await absence(u, '2026-10-12', '2026-10-13');
    await absence(u, '2026-10-15', '2026-10-15', 'requested');
    const m = await missing();
    expect(m.days).toHaveLength(12);
    expect(m.days).not.toContain('2026-10-26'); // national holiday
    expect(m.runs).toEqual(['08-09', '14-14', '16-19', '21-30']);
    const e = await evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, 10);
    expect(missingOf(e, [], { started_at: '2026-10-30T07:00:00Z' })).not.toContain('2026-10-30'); // its clock still runs
  });
  it('leaves out a day that was reported as missing, until somebody decides', async () => {
    await work(u, workdays.slice(1));
    await b.db.query(`insert into zt_corrections (org_id, user_id, requested_by, action, change, date_from, date_to, reason) values ($1,$2,$2,'entry_create','{}',$3,$3,'x')`, [b.orgId, u, workdays[0]]);
    expect((await missing()).days).toEqual([]);
    await b.db.query(`update zt_corrections set status = 'rejected' where user_id = $1`, [u]);
    expect((await missing()).days).toEqual([workdays[0]]);
  });
  it('asks for a reason before the month is handed in, and the manager sees it', async () => {
    await work(u, workdays.slice(1));
    await b.as(u);
    const r = await period({ action: 'submit' });
    expect([r.status, r.body.details]).toEqual([422, { missing: ['2026-10-01'] }]);
    expect((await period({ action: 'submit', note: ' ' })).status).toBe(422);
    expect((await period({ action: 'submit', note: 'Gleittag' })).body.period.employee_note).toBe('Gleittag');
    expect((await missing()).days).toEqual(['2026-10-01']);
  });
  it('without a start date nothing is missing before the person was created, and nothing is open after somebody has left', async () => {
    await b.db.query(`update zt_users set employment = employment - 'startDate', created_at = '2026-10-14T08:00:00Z' where id = $1`, [u]);
    expect((await missing()).days[0]).toBe('2026-10-14');
    await b.db.query(`update zt_users set active = false, created_at = '2026-08-03T08:00:00Z' where id = $1`, [u]);
    await b.entry(u, '2026-08-04', '08:00', '12:00');
    expect((await olderOpenMonths(b.db, await b.session(owner), [await b.user(u)], 2026, 11)).map((x) => x.months)).toEqual([[[2026, 8]]]);
  });
  it('older open months are listed, closed ones and those before the start are not', async () => {
    vi.setSystemTime(new Date('2027-01-04T09:00:00Z'));
    try {
      await b.db.query(`update zt_users set created_at = '2026-09-10T08:00:00Z' where id = $1`, [u]);
      await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,10,'submitted')`, [b.orgId, u]);
      expect((await olderOpenMonths(b.db, await b.session(owner), [await b.user(u)], 2026, 12)).map((x) => x.months)).toEqual([[[2026, 9], [2026, 11]]]);
    } finally {
      vi.setSystemTime(new Date(NOW));
    }
  });
});

it('approves in one go only what the employee confirmed and what shows nothing to look at', async () => {
  await work(u);
  await work(other);
  await work(manager);
  for (const [id, note] of [[u, null], [other, 'Bitte ansehen'], [manager, null]] as const) {
    await b.as(id);
    expect((await period({ action: 'submit', note })).status).toBe(200);
  }
  const items = [u, other, manager].map((userId) => ({ userId, year: 2026, month: 10 }));
  await b.as(u);
  expect((await period({ action: 'approve_clean', items })).status).toBe(403);
  await b.as(manager);
  const r = (await period({ action: 'approve_clean', items })).body.results;
  expect(r.map((x: { error?: string }) => x.error ?? 'ok')).toEqual(['ok', 'Bitte einzeln prüfen: Anmerkung.', 'Eigener Monat.']);
  expect((await period({ action: 'approve_clean', items: items.slice(0, 1) })).body.results[0].error).toContain('bereits freigegeben');
  // changed after the confirmation: has to be looked at
  await b.as(owner);
  await b.entry(manager, '2026-10-31', '08:00', '09:00');
  expect((await period({ action: 'approve_clean', items: items.slice(2) })).body.results[0].error).toContain('seit der Bestätigung geändert');
});

it('reminds once a day, and only of something that is open', async () => {
  const mails = async () => (await b.db.query<{ to_email: string }>(`select * from zt_mail_log where template = 'open_points'`)).rows.length;
  await work(u, workdays.slice(2));
  await b.as(manager);
  const both = await Promise.all([period({ action: 'remind', userId: u }), period({ action: 'remind', userId: u })]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 429]);
  expect(await mails()).toBe(1);
  expect((await period({ action: 'remind', userId: manager })).status).toBe(400);
  expect((await period({ action: 'remind', userId: other, month: 11 })).status).toBe(400); // nothing missing yet
  await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,10,'submitted')`, [b.orgId, other]);
  expect((await period({ action: 'remind', userId: other })).status).toBe(409);
  expect(await mails()).toBe(1);
});

describe('a manager ends a forgotten clock', () => {
  const startedAt = '2026-10-30T07:00:00.000Z'; // Friday 08:00
  const end = (more: object = {}) => b.call(clock.POST, { body: { action: 'stop', userId: u, startedAt, endedAt: '2026-10-30T16:00:00.000Z', reason: 'laut Telefonat', ...more } });
  beforeEach(async () => {
    await b.db.query(`insert into zt_timers (user_id, org_id, started_at, type, location) values ($1,$2,$3,'work','office')`, [u, b.orgId, startedAt]);
    await b.as(manager);
  });
  it('books that day, says who entered the end, and leaves nothing running', async () => {
    expect((await end()).status).toBe(200);
    const { rows } = await b.db.query<{ date: string; note: string; source: string; end_at: string; created_by: string }>(`select * from zt_time_entries where user_id = $1`, [u]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ date: '2026-10-30', source: 'correction', note: 'Ende eingetragen von Nina Leitung: laut Telefonat' });
    expect(new Date(rows[0].end_at).toISOString()).toBe('2026-10-30T16:00:00.000Z');
    expect((await end()).status).toBe(409);
  });
  it('keeps the manager\'s entry whole when the person\'s own note is long', async () => {
    await b.db.query(`update zt_timers set note = $2 where user_id = $1`, [u, 'x'.repeat(500)]);
    expect((await end()).status).toBe(200);
    const { note } = (await b.db.query<{ note: string }>(`select note from zt_time_entries where user_id = $1`, [u])).rows[0];
    expect([note.length, note.endsWith('Ende eingetragen von Nina Leitung: laut Telefonat')]).toEqual([500, true]);
  });
  it('needs a reason and a plausible end, and never touches another clock', async () => {
    expect((await end({ reason: '' })).status).toBe(400);
    expect((await end({ endedAt: undefined })).status).toBe(400);
    expect((await end({ endedAt: '2026-10-31T07:00:00.000Z' })).status).toBe(409);
    expect((await end({ endedAt: '2026-10-30T06:00:00.000Z' })).status).toBe(400);
    expect((await end({ startedAt: '2026-10-30T07:01:00.000Z' })).status).toBe(409);
    await b.as(other);
    expect((await end()).status).toBe(401);
    await b.as(manager);
    expect((await end({ action: 'discard', endedAt: undefined })).status).toBe(200);
    expect((await b.db.query(`select 1 from zt_time_entries where user_id = $1`, [u])).rows).toHaveLength(0);
  });
});
