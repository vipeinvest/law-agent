import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, pdfText, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as decide from '@/app/api/corrections/[id]/route';
import * as corrections from '@/app/api/corrections/route';
import * as entryById from '@/app/api/entries/[id]/route';
import * as journal from '@/app/api/export/journal/route';
import * as meExport from '@/app/api/me/export/route';
import * as periods from '@/app/api/periods/route';
import { canCountersign, countersignedAt, monthsToConfirm, needsCountersign, unconfirmed } from '@/lib/countersign';
import type { Session } from '@/lib/auth';
import { runRetention } from '@/lib/maintenance';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let admin: string;
let nina: string;
beforeAll(async () => {
  b = await createBench();
  admin = await b.addUser('admin', 'Manu Admin', { startDate: '2026-11-01' });
  nina = await b.addUser('manager', 'Nina Leitung');
});
afterAll(() => b.close());

const waiting = async (id: string) => monthsToConfirm(b.db, { org: await b.org(), user: await b.user(id) } as Session);
const send = (body: object) => b.call(periods.POST, { body: { year: 2026, month: 11, ...body } });
const read = async (id: string, month = 11) => evaluateUserMonth(b.db, await b.org(), await b.user(id), 2026, month);
/** What the pages ask about one month and what the lists ask in SQL has to be the same. */
async function asked(id: string) {
  const e = await read(id);
  const { rows } = await b.db.query<{ open: boolean }>(`select ${unconfirmed('p')} as open from zt_periods p where user_id = $1`, [id]);
  expect(rows[0]?.open ?? false).toBe(needsCountersign(e));
  expect((await waiting(id)).length).toBe(needsCountersign(e) ? 1 : 0);
  return needsCountersign(e);
}
const pdf = async (id: string) => pdfText(new Uint8Array(await (await b.call(journal.GET, { url: `/api/export/journal?year=2026&month=11&userId=${id}` })).res.arrayBuffer()));
async function person(name: string) {
  const id = await b.addUser('employee', name, { startDate: '2026-11-01' }, nina);
  return { id, entry: await b.entry(id, '2026-11-03', '08:00', '16:00', 30) };
}
async function approve(id: string, as = nina) {
  await b.as(as);
  const r = await send({ action: 'approve', gapsSeen: true, userId: id });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.period.approved_at as string;
}

describe('countersigning an approved month', () => {
  it('asks when the month was approved without the person, and holds what they confirm', async () => {
    const { id } = await person('Eva Frei');
    const approvedAt = await approve(id);
    expect(await asked(id)).toBe(true);
    expect(await pdf(id)).toContain('ohne Bestätigung der Arbeitnehmer:in');
    expect((await send({ action: 'countersign', approvedAt })).status).toBe(409); // the manager has no such month
    await b.as(id);
    expect((await send({ action: 'countersign', approvedAt: '2026-12-01T00:00:00.000Z' })).status).toBe(409);
    expect((await send({ action: 'countersign', approvedAt })).status).toBe(200);
    const at = countersignedAt((await read(id)).period);
    expect(at).toBeTruthy();
    expect((await send({ action: 'countersign', approvedAt })).status).toBe(200);
    expect(countersignedAt((await read(id)).period)).toBe(at);
    expect(await asked(id)).toBe(false);
    const text = await pdf(id);
    expect(text).toContain('Freigegebene Fassung elektronisch bestätigt durch Eva Frei');
    expect(text).not.toContain('ohne Bestätigung');
    expect((await b.call(meExport.GET, { url: '/?format=json' })).body.periods[0].countersigned_at).toBeTruthy();
    expect((await b.db.query(`select 1 from zt_audit_log where action = 'period.countersign' and actor_id = $1`, [id])).rows).toHaveLength(1);
  });
  it('is over with a new approval, and with an open month', async () => {
    const { id } = await person('Tom Voll');
    const first = await approve(id);
    await b.as(id);
    await send({ action: 'countersign', approvedAt: first });
    await b.as(admin);
    expect((await send({ action: 'reopen', userId: id, reason: 'Pause fehlt' })).status).toBe(200);
    expect(countersignedAt((await read(id)).period)).toBeNull();
    expect(await asked(id)).toBe(false);
    await b.as(id);
    expect((await send({ action: 'countersign', approvedAt: first })).status).toBe(409);
    await approve(id);
    expect(await asked(id)).toBe(true);
    await b.as(id);
    expect((await send({ action: 'countersign', approvedAt: first })).status).toBe(409);
  });
  it('is not asked of somebody who handed the month in as it was approved, only when it was changed since', async () => {
    for (const change of [false, true]) {
      const { id, entry } = await person(change ? 'Ida Anders' : 'Udo Gleich');
      await b.as(id);
      expect((await send({ action: 'submit', note: 'Nur ein Tag' })).status).toBe(200);
      await b.as(nina);
      if (change) expect((await b.call(entryById.PATCH, { method: 'PATCH', params: { id: entry }, body: { breakMinutes: 45 } })).status).toBe(200);
      await approve(id);
      expect(await asked(id)).toBe(change);
    }
  });
  it('asks when a manager handed it in, not when somebody approved the own month', async () => {
    const { id } = await person('Lea Ohne');
    await b.as(nina);
    expect((await send({ action: 'submit', userId: id, note: 'ohne Handy' })).status).toBe(200);
    await approve(id);
    expect(await asked(id)).toBe(true);
    await b.entry(admin, '2026-11-03', '08:00', '16:00', 30);
    await approve(admin, admin);
    expect(await asked(admin)).toBe(false);
    expect(await pdf(admin)).not.toContain('ohne Bestätigung');
  });
  it('is no longer asked for on the start page two months after the approval', async () => {
    const { id } = await person('Pia Alt');
    await approve(id);
    await b.db.query(`update zt_periods set approved_at = now() - interval '61 days' where user_id = $1`, [id]);
    expect(await waiting(id)).toEqual([]);
    expect(needsCountersign(await read(id))).toBe(true);
  });  it('waits while a correction is undecided, and asks again when it was made', async () => {
    const { id, entry } = await person('Mia Mehr');
    const approvedAt = await approve(id);
    await b.as(id);
    const { status, body } = await b.call(corrections.POST, { body: { action: 'entry_update', targetId: entry, reason: 'länger da', entry: { date: '2026-11-03', start: '08:00', end: '18:00', breakMinutes: 30 } } });
    expect(status, JSON.stringify(body)).toBe(201);
    expect(await waiting(id)).toEqual([]);
    expect(await send({ action: 'countersign', approvedAt })).toMatchObject({ status: 409, body: { error: expect.stringContaining('Korrektur beantragt') } });
    await b.as(admin);
    expect((await b.call(decide.PATCH, { method: 'PATCH', params: { id: body.id }, body: { decision: 'apply' } })).status).toBe(200);
    expect(await waiting(id)).toEqual([{ year: 2026, month: 11 }]);
  });
  it('asks when the week that began in the month before moves overtime after the hand-in', async () => {
    const id = await b.addUser('employee', 'Otto Woche', { startDate: '2026-08-31', trackingStart: '2026-08-31' }, nina);
    for (const d of ['2026-09-28', '2026-09-29', '2026-10-01', '2026-10-02']) await b.entry(id, d, '08:00', '16:30', 30);
    await b.entry(id, '2026-10-03', '08:00', '10:00', 0);
    await b.as(id);
    expect((await send({ action: 'submit', month: 10, note: 'x' })).status).toBe(200);
    await b.entry(id, '2026-09-30', '08:00', '16:30', 30);
    await b.as(nina);
    expect((await send({ action: 'approve', gapsSeen: true, month: 10, userId: id })).status).toBe(200);
    expect(await read(id, 10)).toMatchObject({ changedAfterSubmission: false, recalculatedAfterSubmission: true });
    expect(await waiting(id)).toEqual([{ year: 2026, month: 10 }]);
  });
  it('is not asked after the end of the trial, nor marked for people without access', async () => {
    const { id } = await person('Rosa Rand');
    await approve(id);
    await b.db.query(`update zt_orgs set trial_ends_at = now() - interval '1 day' where id = $1`, [b.orgId]);
    expect(await waiting(id)).toEqual([]);
    await b.db.query(`update zt_orgs set trial_ends_at = null where id = $1`, [b.orgId]);
    const u = await b.user(id);
    expect([u, { ...u, email: null }, { ...u, active: false }, { ...u, role: 'payroll' as const }, { ...u, employment: { recordsTime: false } }].map((x) => canCountersign(x as typeof u))).toEqual([true, false, false, false, false]);
  });
  it('leaves no address behind when somebody is anonymised', async () => {
    const { id } = await person('Nora Netz');
    const approvedAt = await approve(id);
    await b.as(id);
    await send({ action: 'countersign', approvedAt });
    await b.db.query(`update zt_periods set countersigned_ip = '81.10.7.7' where user_id = $1`, [id]);
    await b.as(admin);
    await send({ action: 'reopen', userId: id, reason: 'x' });
    await b.db.query(`update zt_users set active = false, employment = employment || '{"startDate":"2016-01-01","endDate":"2017-01-31"}' where id = $1`, [id]);
    expect((await runRetention(b.db, b.orgId, { id: admin, email: null })).anonymized).toBe(1);
    const { rows } = await b.db.query(`select 1 from zt_audit_log where coalesce(before::text, '') || coalesce(after::text, '') like '%81.10.7.7%' union all select 1 from zt_periods where countersigned_ip = '81.10.7.7'`);
    expect(rows).toEqual([]);
  });
});
