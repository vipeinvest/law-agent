import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as usersRoute from '@/app/api/admin/users/route';
import * as entries from '@/app/api/entries/route';
import * as periods from '@/app/api/periods/route';
import { evaluateUserMonth } from '@/lib/period';
import { backfillSnapshots } from '@/lib/period-backfill';

let b: Bench;
let admin: string;
beforeAll(async () => {
  b = await createBench();
  admin = await b.addUser('admin', 'Manu Admin');
});
afterAll(async () => {
  await b.close();
});

const H = 60;
const post = async (body: Record<string, unknown>) => {
  await b.as(admin);
  const r = await b.call(periods.POST, { body: { year: 2026, ...body } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.period;
};
const ask = async (userId: string, month: number) => (await b.call(periods.GET, { url: `/api/periods?userId=${userId}&year=2026&month=${month}` })).body;
const read = async (u: string, m: number) => evaluateUserMonth(b.db, await b.org(), await b.user(u), 2026, m);
const figures = async (u: string, m: number) => {
  const { summary: s } = await read(u, m);
  return { target: s.targetMinutes, start: s.balanceStartMinutes, end: s.balanceEndMinutes, correction: s.balanceCorrectionMinutes ?? 0 };
};
async function contract(u: string, patch: Record<string, unknown>) {
  await b.as(admin);
  const { employment } = await b.user(u);
  expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id: u, employment: { ...employment, ...patch } } })).status).toBe(200);
}
/** October (Soll 176:00, one holiday) and November approved with 40 h; since then the contract has 30 h. */
async function person(name: string) {
  const u = await b.addUser('employee', name, { startDate: '2026-10-01' });
  await post({ action: 'approve', userId: u, month: 10 });
  await post({ action: 'approve', userId: u, month: 11 });
  return u;
}

describe('reopening an approved month after a contract change', () => {
  it('keeps the contract of the approval: without a change the same figures come out again', async () => {
    const u = await person('Lena Laufend');
    const [oct, dec] = [await figures(u, 10), await figures(u, 12)];
    expect(oct.target).toBe(176 * H);
    await contract(u, { weeklyMinutes: 1800 });

    await post({ action: 'reopen', userId: u, month: 10, reason: 'Notiz' });
    const open = await read(u, 10);
    expect(open.keptTerms).toBe(true);
    expect(open.employment.weeklyMinutes).toBe(2400);
    expect(await figures(u, 10)).toEqual(oct);
    expect(await figures(u, 11)).toMatchObject({ target: 21 * 8 * H });
    expect((await figures(u, 12)).start).toBe(dec.start);

    await b.as(u);
    expect((await b.call(periods.POST, { body: { action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' } })).status).toBe(200);
    expect(await figures(u, 10)).toEqual(oct);
    await post({ action: 'approve', userId: u, month: 10 });
    expect(await figures(u, 10)).toEqual(oct);
    expect((await read(u, 10)).keptTerms).toBe(false);
    expect(await figures(u, 12)).toMatchObject({ start: dec.start, correction: 0 });
    // and once more: the kept contract is part of the new approval
    await post({ action: 'reopen', userId: u, month: 10, reason: 'Nachtrag' });
    await b.as(admin);
    expect((await b.call(entries.POST, { body: { userId: u, date: '2026-10-05', start: '08:00', end: '09:00', breakMinutes: 0 } })).status).toBe(201);
    await post({ action: 'approve', userId: u, month: 10 });
    expect(await figures(u, 10)).toEqual({ ...oct, end: oct.end + H });
    expect(await figures(u, 12)).toMatchObject({ start: dec.start + H, correction: H });
  });

  it('shows both calculations beforehand and uses the current contract only when chosen', async () => {
    const u = await person('Lena Wahl');
    await b.as(admin);
    expect(await ask(u, 10)).toEqual({ laterClosed: ['November 2026'], sharedWeek: 'November 2026' }); // nothing to decide
    await contract(u, { weeklyMinutes: 1800 });
    const preview = await ask(u, 10);
    expect(preview.terms.kept).toEqual([]);
    expect(preview.terms.today).toContainEqual({ field: 'targetMinutes', label: 'Soll', unit: 'min', stored: 176 * H, recalculated: 132 * H });
    await post({ action: 'reopen', userId: u, month: 10, reason: 'Vertrag war falsch', terms: 'today' });
    expect(await figures(u, 10)).toMatchObject({ target: 132 * H });
    expect((await read(u, 10)).keptTerms).toBe(false);
    await post({ action: 'approve', userId: u, month: 10 });
    expect(await figures(u, 10)).toMatchObject({ target: 132 * H });
    const log = await b.db.query<{ after: { terms: string } }>(`select after from zt_audit_log where action = 'period.reopen' and after->>'user_id' = $1`, [u]);
    expect(log.rows.map((r) => r.after.terms)).toEqual(['today']);
  });

  it('a month taken over from before: says that the old contract is not on record', async () => {
    const u = await person('Lena Altbestand');
    await b.db.query(`update zt_periods set snapshot = null where user_id = $1`, [u]);
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1800}' where id = $1`, [u]);
    await backfillSnapshots(b.db);
    const { terms } = await ask(u, 10);
    expect(terms.kept).toBeNull();
    expect(terms.today).toContainEqual({ field: 'targetMinutes', label: 'Soll', unit: 'min', stored: 176 * H, recalculated: 132 * H });
    await post({ action: 'reopen', userId: u, month: 10, reason: 'x' });
    expect((await read(u, 10)).keptTerms).toBe(false);
    expect(await figures(u, 10)).toMatchObject({ target: 132 * H });
  });

  it('a submitted month that was never approved has no contract to keep', async () => {
    const u = await b.addUser('employee', 'Lena Eingereicht', { startDate: '2026-10-01' });
    await b.as(u);
    await b.call(periods.POST, { body: { action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' } });
    await contract(u, { weeklyMinutes: 1800 });
    expect(await ask(u, 10)).toEqual({ laterClosed: [] });
    await post({ action: 'reopen', userId: u, month: 10, reason: 'x' });
    expect(await figures(u, 10)).toMatchObject({ target: 132 * H });
  });
});
