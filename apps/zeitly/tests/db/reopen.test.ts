import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as usersRoute from '@/app/api/admin/users/route';
import * as entries from '@/app/api/entries/route';
import * as periods from '@/app/api/periods/route';
import { changeFrom } from '@/domain/contract';
import { orgRules, userEmployment } from '@/lib/org';
import { evaluateUserMonth } from '@/lib/period';
import { backfillSnapshots } from '@/lib/period-backfill';
import { withoutWaiting } from '@/lib/periods';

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
  await post({ action: 'approve', gapsSeen: true, userId: u, month: 10 });
  await post({ action: 'approve', gapsSeen: true, userId: u, month: 11 });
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
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 10 });
    expect(await figures(u, 10)).toEqual(oct);
    expect((await read(u, 10)).keptTerms).toBe(false);
    expect(await figures(u, 12)).toMatchObject({ start: dec.start, correction: 0 });
    // and once more: the kept contract is part of the new approval
    await post({ action: 'reopen', userId: u, month: 10, reason: 'Nachtrag' });
    await b.as(admin);
    expect((await b.call(entries.POST, { body: { userId: u, date: '2026-10-05', start: '08:00', end: '09:00', breakMinutes: 0 } })).status).toBe(201);
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 10 });
    expect(await figures(u, 10)).toEqual({ ...oct, end: oct.end + H });
    expect(await figures(u, 12)).toMatchObject({ start: dec.start + H, correction: H });
  });

  it('shows both calculations beforehand and uses the current contract only when chosen', async () => {
    const u = await person('Lena Wahl');
    await b.as(admin);
    expect(await ask(u, 10)).toEqual({ laterClosed: ['November 2026'], sharedWeek: { month: 'November 2026', from: '2026-10-26', to: '2026-11-01' } }); // nothing to decide
    await contract(u, { weeklyMinutes: 1800 });
    const preview = await ask(u, 10);
    expect(preview.terms.kept).toEqual([]);
    expect(preview.terms.today).toContainEqual({ field: 'targetMinutes', label: 'Soll', unit: 'min', stored: 176 * H, recalculated: 132 * H });
    await post({ action: 'reopen', userId: u, month: 10, reason: 'Vertrag war falsch', terms: 'today' });
    expect(await figures(u, 10)).toMatchObject({ target: 132 * H });
    expect((await read(u, 10)).keptTerms).toBe(false);
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 10 });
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
    expect(terms).toMatchObject({ lost: true, kept: terms.today });
    expect(terms.today).toContainEqual({ field: 'targetMinutes', label: 'Soll', unit: 'min', stored: 176 * H, recalculated: 132 * H });
    await post({ action: 'reopen', userId: u, month: 10, reason: 'x' });
    expect((await read(u, 10)).keptTerms).toBe(false);
    expect(await figures(u, 10)).toMatchObject({ target: 132 * H });
  });

  it('offers the choice when only the way overtime is settled has changed', async () => {
    const [{ settings }] = (await b.db.query<{ settings: object }>(`select settings from zt_orgs where id = $1`, [b.orgId])).rows;
    await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ overtimeAccount: { from: '2026-01', overtime: 'pay', extra: 'pay', surcharge: 'pay', percent50: 50, percent100: 100 } })]);
    const u = await b.addUser('employee', 'Lena Allin', { startDate: '2026-10-01' });
    await b.entry(u, '2026-10-05', '08:00', '18:00');
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 10 });
    expect((await read(u, 10)).summary.settlement).toMatchObject({ rule: 'pay', paid50: 2 * H, covered: 0 });
    await contract(u, { allIn: true });
    const { terms } = await ask(u, 10);
    expect(terms).toEqual({ lost: false, kept: [], today: [{ field: 'paid_ot50', label: 'Überstunden 50 %, ausbezahlt', unit: 'min', stored: 2 * H, recalculated: 0 }] });
    // only which part of it has the higher surcharge
    const v = await b.addUser('employee', 'Lena Spät', { startDate: '2026-10-01' });
    await b.entry(v, '2026-10-05', '11:00', '21:30');
    await post({ action: 'approve', gapsSeen: true, userId: v, month: 10 });
    await b.db.query(`update zt_orgs set settings = settings || '{"nightStart":"20:00"}' where id = $1`, [b.orgId]);
    await b.as(admin);
    expect((await ask(v, 10)).terms.today).toMatchObject([{ field: 'paid_ot50', stored: 150, recalculated: 60 }, { field: 'paid_ot100', stored: 0, recalculated: 90 }]);
    await b.db.query(`update zt_orgs set settings = $2 where id = $1`, [b.orgId, JSON.stringify(settings)]);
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

describe('a week across two closed months', () => {
  const status = async (u: string) => (await b.db.query<{ month: number; status: string }>(`select month, status from zt_periods where user_id = $1 order by month`, [u])).rows.map((r) => `${r.month} ${r.status}`);

  it('both open in one step, with their own contract and the same reason; the overtime of the week is there after approving again', async () => {
    const u = await person('Wanda Woche');
    await contract(u, { weeklyMinutes: 1800 });
    const { sharedWeek } = await ask(u, 10);
    expect(sharedWeek).toMatchObject({ month: 'November 2026', from: '2026-10-26', to: '2026-11-01', terms: { kept: [] } });
    expect(sharedWeek.terms.today).toContainEqual({ field: 'targetMinutes', label: 'Soll', unit: 'min', stored: 168 * H, recalculated: 126 * H });
    const nov = await figures(u, 11);

    expect(await post({ action: 'reopen', userId: u, month: 10, reason: 'Woche 44', withNext: true })).toMatchObject({ month: 10, status: 'reopened' });
    expect(await status(u)).toEqual(['10 reopened', '11 reopened']);
    expect(await figures(u, 11)).toEqual(nov);
    const log = await b.db.query<{ after: { month: number; reason: string; terms: string } }>(`select after from zt_audit_log where action = 'period.reopen' and after->>'user_id' = $1 order by id`, [u]);
    expect(log.rows.map((r) => r.after)).toMatchObject([{ month: 10, reason: 'Woche 44', terms: 'approval' }, { month: 11, reason: 'Woche 44', terms: 'approval' }]);

    // 8 h each from Tuesday to Sunday after the public holiday on Monday, which counts like work: what goes beyond 40 h
    // belongs to the end of the week, in November
    await b.as(admin);
    for (const date of ['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01']) expect((await b.call(entries.POST, { body: { userId: u, date, start: '08:00', end: '16:30', breakMinutes: 30 } })).status).toBe(201);
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 10 });
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 11 });
    expect([(await read(u, 10)).summary.overtimeMinutes, (await read(u, 11)).summary.overtimeMinutes]).toEqual([0, 16 * H]);
    expect((await figures(u, 11)).start).toBe((await figures(u, 10)).end);
  });

  it('uses the current contract for both when chosen', async () => {
    const u = await person('Wanda Wahl');
    await contract(u, { weeklyMinutes: 1800 });
    await post({ action: 'reopen', userId: u, month: 10, reason: 'Vertrag war falsch', terms: 'today', withNext: true });
    expect([(await figures(u, 10)).target, (await figures(u, 11)).target]).toEqual([132 * H, 126 * H]);
  });

  it('leaves a next month alone that is open or only submitted, and opens neither when it may not', async () => {
    const u = await b.addUser('employee', 'Wanda Weiter', { startDate: '2026-10-01' });
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 10 });
    await b.as(u);
    expect((await b.call(periods.POST, { body: { action: 'submit', year: 2026, month: 11, note: 'x' } })).status).toBe(200);
    await b.as(admin);
    expect((await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2026, month: 10, reason: ' ', withNext: true } })).status).toBe(400);
    expect(await status(u)).toEqual(['10 approved', '11 submitted']);
    await post({ action: 'reopen', userId: u, month: 10, reason: 'x', withNext: true });
    expect(await status(u)).toEqual(['10 reopened', '11 submitted']);
    // the month is open already: the next one must not be opened on the side
    await b.db.query(`update zt_periods set status = 'approved' where user_id = $1 and month = 11`, [u]);
    await b.as(admin);
    expect((await b.call(periods.POST, { body: { action: 'reopen', userId: u, year: 2026, month: 10, reason: 'x', withNext: true } })).status).toBe(409);
    expect(await status(u)).toEqual(['10 reopened', '11 approved']);
  });

  it('says beforehand what becomes of the later month, also when only its contract changed', async () => {
    const u = await person('Wanda Vertrag');
    const employment = userEmployment(await b.user(u), orgRules(await b.org()));
    await b.db.query(`update zt_users set employment = $2 where id = $1`, [u, JSON.stringify(changeFrom(employment, { ...employment, weeklyMinutes: 1800 }, '2026-11-01'))]);
    await b.as(admin);
    const preview = await ask(u, 10);
    expect(preview.terms).toBeUndefined();
    expect(preview.sharedWeek.terms).toMatchObject({ kept: [], today: expect.arrayContaining([{ field: 'targetMinutes', label: 'Soll', unit: 'min', stored: 168 * H, recalculated: 126 * H }]) });
  });

  it('the later month is shown as it comes out when the holiday in the shared week counts in another way', async () => {
    await b.db.query(`update zt_orgs set settings = settings || '{"holidayPayFrom":"2026-01"}' where id = $1`, [b.orgId]);
    for (const terms of ['keep', 'today'] as const) {
      const u = await b.addUser('employee', `Wanda Feiertag ${terms}`, { startDate: '2026-10-01', weeklyMinutes: 1800, holidayRule: 'pay' });
      for (const day of [26, 27, 28, 29, 30]) await b.entry(u, `2026-10-${day}`, '08:00', '14:00');
      for (const month of [10, 11]) await post({ action: 'approve', gapsSeen: true, userId: u, month });
      const before = (await read(u, 11)).summary.mehrarbeitMinutes;
      await b.db.query(`update zt_users set employment = employment || '{"holidayRule":"time"}' where id = $1`, [u]);
      await b.as(admin);
      const { sharedWeek } = await ask(u, 10);
      expect(sharedWeek.terms.kept).toEqual([]);
      expect(sharedWeek.terms.today).toContainEqual(expect.objectContaining({ field: 'mehrarbeitMinutes', stored: 0, recalculated: 6 * H }));
      await post({ action: 'reopen', userId: u, month: 10, reason: 'x', terms, withNext: true });
      expect([before, (await read(u, 11)).summary.mehrarbeitMinutes]).toEqual([0, terms === 'today' ? 6 * H : 0]);
    }
    await b.db.query(`update zt_orgs set settings = settings - 'holidayPayFrom' where id = $1`, [b.orgId]);
  });

  it('a month handed in again still has its contract: says what today’s would change in both', async () => {
    const u = await person('Wanda Wieder');
    await contract(u, { weeklyMinutes: 1800 });
    await post({ action: 'reopen', userId: u, month: 10, reason: 'x' });
    await b.as(u);
    expect((await b.call(periods.POST, { body: { action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' } })).status).toBe(200);
    await b.as(admin);
    const preview = await ask(u, 10);
    expect(preview.terms).toMatchObject({ lost: false, kept: [] });
    expect(preview.terms.today).toContainEqual({ field: 'targetMinutes', label: 'Soll', unit: 'min', stored: 176 * H, recalculated: 132 * H });
    await post({ action: 'reopen', userId: u, month: 10, reason: 'x', terms: 'today', withNext: true });
    expect([(await figures(u, 10)).target, (await figures(u, 11)).target]).toEqual([132 * H, 126 * H]);
  });

  it('work on a holiday in the shared week counts the same whether the earlier month is open or closed', async () => {
    await b.db.query(`update zt_orgs set settings = settings || '{"holidayPayFrom":"2026-01"}' where id = $1`, [b.orgId]);
    const u = await b.addUser('employee', 'Wanda Gleich', { startDate: '2026-10-01', weeklyMinutes: 1800, holidayRule: 'pay' });
    for (const day of [26, 27, 28, 29, 30]) await b.entry(u, `2026-10-${day}`, '08:00', '16:00');
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 10 });
    await contract(u, { weeklyMinutes: 1200 });
    await post({ action: 'approve', gapsSeen: true, userId: u, month: 11 });
    const before = (await read(u, 11)).summary.mehrarbeitMinutes;
    await b.as(admin);
    expect((await ask(u, 10)).sharedWeek.terms.kept).toEqual([]);
    await post({ action: 'reopen', userId: u, month: 10, reason: 'x', withNext: true });
    expect((await read(u, 11)).summary.mehrarbeitMinutes).toBe(before);
    for (const month of [10, 11]) await post({ action: 'approve', gapsSeen: true, userId: u, month });
    expect((await read(u, 11)).summary.mehrarbeitMinutes).toBe(before);
    await b.db.query(`update zt_orgs set settings = settings - 'holidayPayFrom' where id = $1`, [b.orgId]);
  });

  it('a later month without its contract is shown for either choice of the earlier one', async () => {
    await b.db.query(`update zt_orgs set settings = settings || '{"holidayPayFrom":"2026-01"}' where id = $1`, [b.orgId]);
    for (const terms of ['keep', 'today'] as const) {
      const u = await b.addUser('employee', `Wanda Halb ${terms}`, { startDate: '2026-10-01', weeklyMinutes: 1800, holidayRule: 'pay' });
      for (const day of [26, 27, 28, 29, 30]) await b.entry(u, `2026-10-${day}`, '08:00', '14:00');
      for (const month of [10, 11]) await post({ action: 'approve', gapsSeen: true, userId: u, month });
      await b.db.query(`update zt_periods set snapshot = null where user_id = $1 and month = 11`, [u]);
      await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1500,"holidayRule":"time"}' where id = $1`, [u]);
      await backfillSnapshots(b.db);
      await b.as(admin);
      const { terms: own, sharedWeek } = await ask(u, 10);
      expect([own.lost, sharedWeek.terms.lost]).toEqual([false, true]);
      const told = sharedWeek.terms[terms === 'keep' ? 'kept' : 'today'].find((d: { field: string }) => d.field === 'mehrarbeitMinutes')?.recalculated;
      await post({ action: 'reopen', userId: u, month: 10, reason: 'x', terms, withNext: true });
      expect((await read(u, 11)).summary.mehrarbeitMinutes).toBe(told);
      expect(told).toBe(terms === 'keep' ? 4 * H : 10 * H); // October pays 6 h for the holiday, by its own contract
    }
    await b.db.query(`update zt_orgs set settings = settings - 'holidayPayFrom' where id = $1`, [b.orgId]);
  });

  it('the earlier month is approved first, or its hours would be missing in the later one', async () => {
    const u = await person('Wanda Reihe');
    await post({ action: 'reopen', userId: u, month: 10, reason: 'x', withNext: true });
    await b.as(admin);
    const early = await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: u, year: 2026, month: 11 } });
    expect([early.status, early.body.error]).toEqual([409, 'Bitte zuerst Oktober 2026 freigeben: Der Monat ist wieder geöffnet, und eine Woche reicht in beide Monate.']);
    const row = (month: number) => ({ p: { user_id: u, year: 2026, month } });
    expect(await withoutWaiting(b.db, b.orgId, [row(11)])).toEqual([]);
    // handed in again it can still be corrected
    await b.as(u);
    expect((await b.call(periods.POST, { body: { action: 'submit', year: 2026, month: 10, note: 'Nur ein Teil gebucht' } })).status).toBe(200);
    await b.as(admin);
    const again = await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: u, year: 2026, month: 11 } });
    expect([again.status, again.body.error]).toEqual([409, 'Bitte zuerst Oktober 2026 freigeben: Der Monat ist eingereicht, und eine Woche reicht in beide Monate.']);
    expect(await withoutWaiting(b.db, b.orgId, [row(11)])).toEqual([]);
    expect(await withoutWaiting(b.db, b.orgId, [row(10), row(11), row(12)])).toHaveLength(3);
    for (const month of [10, 11]) await post({ action: 'approve', gapsSeen: true, userId: u, month });
    // February 2027 begins on a Monday: nothing is shared
    const v = await b.addUser('employee', 'Wanda Montag', { startDate: '2027-01-01' });
    await post({ action: 'approve', gapsSeen: true, userId: v, year: 2027, month: 1 });
    await post({ action: 'reopen', userId: v, year: 2027, month: 1, reason: 'x' });
    await post({ action: 'approve', gapsSeen: true, userId: v, year: 2027, month: 2 });
  });
});
