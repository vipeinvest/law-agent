import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import { listTemplates } from '@/lib/repo-v2';

/** Several shifts changed in one go, and days worked in two parts. */
let b: Bench;
let boss: string, nina: string, otto: string, eva: string, tom: string, far: string;
const MON = '2027-02-01';
const TUE = '2027-02-02';

const post = async (by: string, body: Record<string, unknown>) => {
  await b.as(by);
  return b.call(shiftsApi.POST, { body });
};
const plan = async (userId: string, date: string, more: Record<string, unknown> = {}): Promise<string> => (await post(boss, { action: 'upsert', shift: { userId, date, start: '08:00', end: '16:30', breakMinutes: 30, note: 'Lager', ...more } })).body.shift.id;
const openOne = async () => {
  await post(boss, { action: 'open', shift: { date: TUE, start: '10:00', end: '16:00', breakMinutes: 0 } });
  return (await b.db.query<{ id: string }>(`select id from zt_shifts where user_id is null`)).rows[0].id;
};
/** As the page sends them: with whoever has each of them. */
const chosen = async (ids: string[]) => {
  const { rows: r } = await b.db.query<{ id: string; user_id: string | null }>(`select id, user_id from zt_shifts where id = any($1::uuid[])`, [ids]);
  return ids.map((id) => ({ id, userId: r.find((x) => x.id === id)?.user_id ?? null }));
};
const rows = async () => (await b.db.query<{ who: string; line: string }>(`select coalesce(u.name, 'offen') as who, x.date::text || ' ' || start_time || '-' || end_time || ' ' || break_minutes || ' ' || coalesce(note, '') || ' ' || x.status || case when x.removed then ' weg' else '' end as line from zt_shifts x left join zt_users u on u.id = x.user_id where x.deleted_at is null order by x.date, start_time, 1`)).rows.map((r) => `${r.who}: ${r.line}`);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-01-28T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge');
  nina = await b.addUser('manager', 'Nina');
  otto = await b.addUser('manager', 'Otto');
  eva = await b.addUser('employee', 'Eva', {}, nina);
  tom = await b.addUser('employee', 'Tom', {}, nina);
  far = await b.addUser('employee', 'Fritz', {}, otto);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shift_offers', 'zt_shifts', 'zt_shift_templates', 'zt_mail_log', 'zt_audit_log', 'zt_periods']) await b.db.query(`delete from ${t}`);
});

describe('several shifts at once', () => {
  it('changes what was given and leaves the rest of each as it is', async () => {
    const ids = [await plan(eva, MON), await plan(tom, TUE, { start: '09:00', note: null }), await openOne()];
    expect((await post(nina, { action: 'change', shifts: await chosen(ids), end: '17:00' })).body).toEqual({ count: 3, pending: 0 });
    expect(await rows()).toEqual(['Eva: 2027-02-01 08:00-17:00 30 Lager draft', 'Tom: 2027-02-02 09:00-17:00 30  draft', 'offen: 2027-02-02 10:00-17:00 0  draft']);
    expect((await post(nina, { action: 'change', shifts: await chosen(ids), note: 'Inventur', breakMinutes: 45 })).status).toBe(200);
    expect((await rows()).every((r) => r.includes(' 45 Inventur '))).toBe(true);
    expect((await b.db.query(`select 1 from zt_audit_log where action in ('shift.update', 'shift.open_update')`)).rows.length).toBe(6);
  });

  it('what people know already stays with them until it is published again', async () => {
    const ids = [await plan(eva, MON), await plan(tom, TUE)];
    await post(boss, { action: 'publish', monday: MON, force: true });
    expect((await post(nina, { action: 'change', shifts: await chosen(ids), start: '09:00' })).body).toEqual({ count: 2, pending: 2 });
    // back to what they know: nothing to publish
    expect((await post(nina, { action: 'change', shifts: await chosen(ids), start: '08:00' })).body).toEqual({ count: 2, pending: 0 });
    expect((await post(nina, { action: 'change', shifts: await chosen(ids), remove: true })).body).toEqual({ count: 2, pending: 2 });
    expect(await rows()).toEqual(['Eva: 2027-02-01 08:00-16:30 30 Lager draft weg', 'Tom: 2027-02-02 08:00-16:30 30 Lager draft weg']);
    expect((await post(nina, { action: 'change', shifts: await chosen(ids), start: '09:00' })).status).toBe(409);
  });

  it('all of them or none', async () => {
    const ids = [await plan(eva, MON), await plan(tom, TUE), await openOne()];
    const before = await rows();
    // too long for one of them, somebody of another team, a closed month, gone
    const long = await post(nina, { action: 'change', shifts: await chosen([...ids, await plan(eva, '2027-02-03', { start: '06:00' })]), end: '21:30' });
    expect([long.status, long.body.error]).toEqual([400, expect.stringMatching(/2\.2027, \d\d:00–16:30: Eine Schicht darf netto/)]);
    await b.db.query(`delete from zt_shifts where date = '2027-02-03'`);
    const foreign = await plan(far, '2027-02-04');
    expect((await post(nina, { action: 'change', shifts: await chosen([...ids, foreign]), end: '17:00' })).status).toBe(404);
    await b.db.query(`delete from zt_shifts where id = $1`, [foreign]);
    expect((await post(nina, { action: 'change', shifts: await chosen([...ids, foreign]), end: '17:00' })).status).toBe(409);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1, $2, 2027, 2, 'approved')`, [b.orgId, tom]);
    expect((await post(nina, { action: 'change', shifts: await chosen(ids), remove: true })).status).toBe(409);
    expect(await rows()).toEqual(before);
    expect((await post(nina, { action: 'change', shifts: await chosen(ids) })).status).toBe(400);
    expect((await post(eva, { action: 'change', shifts: await chosen(ids), end: '17:00' })).status).toBe(401);
  });

  it('only as they were chosen: an open one that somebody has by now is left alone', async () => {
    const shifts = await chosen([await openOne()]);
    await b.db.query(`update zt_shifts set user_id = $2 where id = $1`, [shifts[0].id, tom]);
    await post(boss, { action: 'publish', monday: MON, force: true });
    for (const more of [{ remove: true }, { end: '17:00' }]) expect((await post(nina, { action: 'change', shifts, ...more })).status).toBe(409);
    await b.db.query(`update zt_shifts set user_id = $2 where id = $1`, [shifts[0].id, eva]);
    expect((await post(nina, { action: 'change', shifts: [{ ...shifts[0], userId: tom }], remove: true })).status).toBe(409);
    expect(await rows()).toEqual(['Eva: 2027-02-02 10:00-16:00 0  published']);
  });

  it('says how many go at once', async () => {
    const r = await post(nina, { action: 'change', shifts: Array.from({ length: 501 }, () => ({ id: randomUUID(), userId: null })), remove: true });
    expect([r.status, r.body.error]).toEqual([400, 'Höchstens 500 Schichten auf einmal. Bitte in mehreren Schritten ändern.']);
  });
});

describe('a day in two parts', () => {
  const second = { start: '17:00', end: '21:30', breakMinutes: 0 };
  it('becomes two shifts on each day, also without a person', async () => {
    expect((await post(nina, { action: 'upsert', shift: { userId: eva, date: MON, start: '10:30', end: '14:30', breakMinutes: 0, also: [TUE], second } })).status).toBe(200);
    expect(await rows()).toEqual(['Eva: 2027-02-01 10:30-14:30 0  draft', 'Eva: 2027-02-01 17:00-21:30 0  draft', 'Eva: 2027-02-02 10:30-14:30 0  draft', 'Eva: 2027-02-02 17:00-21:30 0  draft']);
    expect((await post(nina, { action: 'open', shift: { date: MON, start: '10:30', end: '14:30', breakMinutes: 0, count: 2, second } })).body).toEqual({ count: 4 });
    expect((await rows()).filter((r) => r.startsWith('offen'))).toEqual([...Array(2).fill('offen: 2027-02-01 10:30-14:30 0  draft'), ...Array(2).fill('offen: 2027-02-01 17:00-21:30 0  draft')]);
  });
  it('the second part comes after the first and both together stay within twelve hours', async () => {
    const part = async (more: Record<string, unknown>) => (await post(nina, { action: 'upsert', shift: { userId: eva, date: MON, start: '10:30', end: '14:30', breakMinutes: 0, second, ...more } })).body.error;
    expect(await part({ end: '17:00' })).toMatch(/nach dem Ende des ersten/);
    expect(await part({ start: '18:00', end: '02:00' })).toMatch(/nach dem Ende des ersten/);
    expect(await part({ start: '06:00' })).toMatch(/12 Stunden/);
    expect(await rows()).toEqual([]);
  });
  it('stands in a template', async () => {
    const t = { action: 'template', name: 'Teildienst', start: '10:30', end: '14:30', breakMinutes: 0, location: 'office' };
    expect((await post(nina, { ...t, second })).status).toBe(200);
    expect((await post(nina, { ...t, second: { ...second, start: '12:00' } })).status).toBe(400);
    expect(await listTemplates(b.db, b.orgId)).toEqual([expect.objectContaining({ name: 'Teildienst', second_start: '17:00', second_end: '21:30', second_break_minutes: 0 })]);
  });
});
