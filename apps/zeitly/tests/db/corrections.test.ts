import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shifts from '@/app/api/admin/shifts/route';
import * as absences from '@/app/api/absences/route';
import * as one from '@/app/api/corrections/[id]/route';
import * as corrections from '@/app/api/corrections/route';
import * as entries from '@/app/api/entries/route';
import * as payroll from '@/app/api/export/payroll/route';
import * as journal from '@/app/api/export/journal/route';
import * as send from '@/app/api/export/send/route';
import * as me from '@/app/api/me/export/route';
import * as periods from '@/app/api/periods/route';
import { decidersOf } from '@/lib/corrections';
import { closedFor } from '@/lib/locks';
import { runRetention } from '@/lib/maintenance';
import { payrollCorrections } from '@/lib/payroll-report';
import { correctionNote } from '@/lib/correction-store';
import { evaluateMonth, evaluateUserMonth } from '@/lib/period';
import { waitingCount } from '@/lib/team';

let b: Bench;
let owner: string, nina: string, lukas: string, lena: string;

beforeAll(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-05T09:00:00Z'), toFake: ['Date'] });
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  lena = await b.addUser('payroll', 'Lena Lohn');
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
let day: string; // 6 October, booked 08:00 – 16:30 with 30 minutes break
beforeEach(async () => {
  for (const t of ['zt_corrections', 'zt_payroll_reports', 'zt_periods', 'zt_mail_log', 'zt_time_entries', 'zt_absences', 'zt_audit_log']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  lukas = await b.addUser('employee', 'Lukas Eigen', { trackingStart: '2026-10-01', startDate: '2026-10-01' }, nina);
  day = await b.entry(lukas, '2026-10-06', '08:00', '16:30', 30);
});

const call = async (who: string, handler: unknown, opts: Parameters<Bench['call']>[1]) => {
  vi.setSystemTime(Date.now() + 1000);
  await b.as(who);
  return b.call(handler as never, opts);
};
const close = async (year: number, month: number) => {
  expect((await call(lukas, periods.POST, { body: { action: 'submit', year, month, note: 'passt' } })).status).toBe(200);
  expect((await call(owner, periods.POST, { body: { action: 'approve', gapsSeen: true, year, month, userId: lukas } })).body.period?.status).toBe('approved');
};
const month = async (m = 10) => evaluateUserMonth(b.db, await b.org(), await b.user(lukas), 2026, m);
const entry = (more: object = {}) => ({ date: '2026-10-06', start: '08:00', end: '18:30', breakMinutes: 30, ...more });
const ask = async (body: object, who = lukas) => call(who, corrections.POST, { body: { reason: 'Ausstempeln vergessen', ...body } });
const askLonger = async () => (await ask({ action: 'entry_update', targetId: day, entry: entry() })).body.id as string;
const decide = (id: string, who = owner, body: object = { decision: 'apply' }) => call(who, one.PATCH, { method: 'PATCH', params: { id }, body });
const preview = (id: string, who = owner) => call(who, one.GET, { params: { id } });
const mails = async () => (await b.db.query<{ to_email: string; subject: string }>(`select to_email, subject from zt_mail_log where org_id = $1 order by created_at`, [b.orgId])).rows;
const email = async (id: string) => (await b.user(id)).email;
const approvals = async (m = 10) => (await b.db.query<{ id: string; approvedAt: string }>(`select id, approved_at as "approvedAt" from zt_periods where org_id = $1 and month = $2 and status = 'approved'`, [b.orgId, m])).rows;
const mark = async (m = 10, list?: object[]) => call(lena, periods.POST, { body: { action: 'export', year: 2026, month: m, periods: list ?? (await approvals(m)) } });
const open = async () => payrollCorrections(b.db, await b.session(lena));

describe('asking for a correction', () => {
  it('is for closed months only', async () => {
    const r = await ask({ action: 'entry_update', targetId: day, entry: entry() });
    expect([r.status, r.body.error]).toEqual([409, 'Der Monat ist offen, du kannst das direkt ändern.']);
    await close(2026, 10);
    expect((await call(lukas, entries.POST, { body: entry({ date: '2026-10-07' }) })).body.error).toMatch(/Oktober 2026 ist freigegeben und gesperrt\. .*Korrektur beantragen/);
    expect((await ask({ action: 'entry_update', targetId: day, entry: entry() })).status).toBe(201);
    expect((await month()).summary.workedMinutes).toBe(480);
  });
  it('tells who can take it over: an admin for an approved month, the manager for a submitted one', async () => {
    await close(2026, 10);
    await askLonger();
    expect(await mails()).toEqual([{ to_email: await email(owner), subject: 'Korrekturantrag: Lukas Eigen' }]);
    expect([await waitingCount(b.db, await b.user(owner)), await waitingCount(b.db, await b.user(nina))]).toEqual([1, 0]);
    await b.entry(lukas, '2026-11-03', '08:00', '12:00');
    await call(lukas, periods.POST, { body: { action: 'submit', year: 2026, month: 11, note: 'passt' } });
    await ask({ action: 'entry_create', entry: entry({ date: '2026-11-04' }) });
    expect((await mails()).at(-1)!.to_email).toBe(await email(nina));
    await b.db.query(`update zt_periods set status = 'submitted' where user_id = $1`, [lukas]);
    await b.as(nina);
    expect(await decidersOf(b.db, await b.session(nina), { user_id: lukas, before: null, change: { date: '2026-11-04' } } as never)).toEqual([await email(owner)]);
    await b.db.query(`update zt_periods set status = 'approved' where user_id = $1 and month = 10`, [lukas]);
    expect(await waitingCount(b.db, await b.user(nina))).toBe(2); // the submitted month and the request
  });
  it('refuses the same request twice, one without a change, broken times and foreign bookings', async () => {
    await close(2026, 10);
    await askLonger();
    expect((await ask({ action: 'entry_delete', targetId: day })).body.error).toBe('Dafür gibt es schon einen offenen Antrag.');
    const add = { action: 'entry_create', entry: entry({ date: '2026-10-07' }) };
    expect([(await ask(add)).status, (await ask(add)).status]).toEqual([201, 409]);
    const other = await b.entry(lukas, '2026-10-08', '08:00', '12:00');
    expect((await ask({ action: 'entry_update', targetId: other, entry: { date: '2026-10-08', start: '08:00', end: '12:00' } })).body.error).toBe('Bitte zuerst etwas ändern.');
    expect((await ask({ action: 'entry_create', entry: { date: '2026-10-09', start: '08:00' } })).status).toBe(400);
    expect((await ask({ action: 'entry_create', entry: entry({ date: '2026-10-09' }), reason: '  ' })).status).toBe(400);
    const eva = await b.addUser('employee', 'Eva Fremd');
    expect((await ask({ action: 'entry_delete', targetId: other }, eva)).status).toBe(403);
  });
  it('can be withdrawn by the person, not by others, and not after the decision', async () => {
    await close(2026, 10);
    const id = await askLonger();
    expect((await call(nina, one.DELETE, { method: 'DELETE', params: { id } })).status).toBe(403);
    expect((await call(lukas, one.DELETE, { method: 'DELETE', params: { id } })).status).toBe(200);
    expect((await decide(id)).body.error).toBe('Der Antrag wurde zurückgezogen.');
    expect((await month()).summary.workedMinutes).toBe(480);
  });
});

describe('taking a correction over', () => {
  it('changes the booking and approves the month again in one step, with the confirmation kept', async () => {
    await close(2026, 10);
    const before = await month();
    const id = await askLonger();
    const r = await decide(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await month();
    expect([after.period!.status, after.summary.workedMinutes, after.summary.balanceEndMinutes - before.summary.balanceEndMinutes]).toEqual(['approved', 600, 120]);
    expect(after.period!.submitted_at).toBe(before.period!.submitted_at);
    expect([after.submission, after.changedAfterSubmission, after.recalculatedAfterSubmission]).toEqual([{ by: 'employee', name: 'Lukas Eigen' }, true, false]);
    const pdf = (await pdfText(new Uint8Array(await (await call(lukas, journal.GET, { url: '/?year=2026&month=10' })).res.arrayBuffer()))).replace(/\s+/g, ' ');
    expect(pdf).toMatch(/Auf Antrag geändert: Buchung 6\.10\.2026: 08:00 – 18:30 statt 08:00 – 16:30 · beantragt am \S+20\d\d von Lukas Eigen/);
    expect(pdf).toContain('Nach der Bestätigung geändert');
    expect((await mails()).at(-1)).toEqual({ to_email: await email(lukas), subject: 'Korrekturantrag entschieden' });
    expect((await decide(id)).body.error).toBe('Der Antrag wurde schon entschieden.');
    const actions = (await b.db.query<{ action: string }>(`select action from zt_audit_log where org_id = $1 and action not like 'export%' order by id`, [b.orgId])).rows.map((x) => x.action);
    expect(actions).toEqual(['period.submit', 'period.approve', 'correction.request', 'period.reopen', 'entry.update', 'correction.apply', 'period.approve']);
  });
  it('the preview shows the same effect and stores nothing', async () => {
    await close(2026, 10);
    const id = await askLonger();
    const state = async () => JSON.stringify(await Promise.all(['zt_periods', 'zt_time_entries', 'zt_corrections', 'zt_audit_log', 'zt_mail_log'].map(async (t) => (await b.db.query(`select * from ${t} order by 1`)).rows)));
    const before = await state();
    const shown = await preview(id);
    expect(await state()).toBe(before);
    expect(shown.body.months).toMatchObject([{ year: 2026, month: 10, reported: false }]);
    expect(shown.body.months[0].differences.map((d: { field: string; stored: number; recalculated: number }) => [d.field, d.stored, d.recalculated])).toEqual([['workedMinutes', 480, 600], ['overtimeMinutes', 0, 120], ['balanceChange', expect.any(Number), expect.any(Number)]]);
    expect((await decide(id)).body).toEqual(shown.body);
  });
  it('a manager cannot open an approved month, but turn the request down; nobody decides the own one', async () => {
    await close(2026, 10);
    const id = await askLonger();
    expect((await preview(id, nina)).status).toBe(403);
    expect((await decide(id, nina)).body.error).toMatch(/Oktober 2026: schon freigegeben/);
    expect((await decide(id, lukas)).status).toBe(401);
    expect((await decide(id, nina, { decision: 'reject', reason: 'War so vereinbart' })).status).toBe(200);
    expect((await b.db.query(`select status, decision_note from zt_corrections where id = $1`, [id])).rows).toEqual([{ status: 'rejected', decision_note: 'War so vereinbart' }]);
    // asked for by the manager: somebody else decides
    const own = (await ask({ action: 'entry_delete', targetId: day, userId: lukas }, nina)).body.id;
    expect((await decide(own, nina, { decision: 'reject', reason: 'doch nicht' })).status).toBe(403);
  });
  it('a submitted month is changed by the manager and stays submitted', async () => {
    // the pages offer a request only where a direct change is refused
    expect([closedFor(await b.session(nina), 'submitted'), closedFor(await b.session(lukas), 'submitted'), closedFor(await b.session(nina), 'approved'), closedFor(await b.session(lukas), 'reopened')]).toEqual([false, true, true, false]);
    await call(lukas, periods.POST, { body: { action: 'submit', year: 2026, month: 10, note: 'passt' } });
    const id = await askLonger();
    expect((await call(nina, periods.POST, { body: { action: 'approve', gapsSeen: true, year: 2026, month: 10, userId: lukas } })).body.error).toMatch(/offenen Korrekturantrag/);
    expect((await decide(id, nina)).status).toBe(200);
    const m = await month();
    expect([m.period!.status, m.summary.workedMinutes, m.changedAfterSubmission]).toEqual(['submitted', 600, true]);
    expect((await call(nina, periods.POST, { body: { action: 'approve', gapsSeen: true, year: 2026, month: 10, userId: lukas } })).body.period.status).toBe('approved');
    expect((await month()).corrections.map((c) => c.what)).toEqual(['Buchung 6.10.2026: 08:00 – 18:30 statt 08:00 – 16:30']);
  });
  it('two requests for one month are taken over one after the other', async () => {
    await close(2026, 10);
    const first = await askLonger();
    const second = (await ask({ action: 'entry_create', entry: entry({ date: '2026-10-07', end: '16:30' }) })).body.id;
    expect([(await decide(first)).status, (await decide(second)).status]).toEqual([200, 200]);
    const m = await month();
    expect([m.summary.workedMinutes, m.corrections.length, m.period!.status]).toEqual([1080, 2, 'approved']);
  });
  it('stops when the booking changed or is gone, and when the change cannot be approved', async () => {
    await close(2026, 10);
    const id = await askLonger();
    const clash = (await ask({ action: 'entry_create', entry: entry({ start: '09:00', end: '10:00', breakMinutes: 0 }) })).body.id;
    expect((await decide(clash)).body.error).toMatch(/überlappende/);
    await b.db.query(`update zt_time_entries set break_minutes = 45 where id = $1`, [day]);
    expect((await decide(id)).body.error).toMatch(/seit dem Antrag geändert/);
    await b.db.query(`update zt_time_entries set deleted_at = now() where id = $1`, [day]);
    expect((await decide(id)).body.error).toMatch(/inzwischen gelöscht/);
    expect((await month()).period!.status).toBe('approved');
    expect((await b.db.query(`select status from zt_corrections where user_id = $1`, [lukas])).rows).toEqual([{ status: 'open' }, { status: 'open' }]);
  });
  it('sick leave over two closed months; the later month starts with the new balance', async () => {
    await b.entry(lukas, '2026-11-03', '08:00', '16:30', 30);
    await close(2026, 10);
    await close(2026, 11);
    const sick = { dateFrom: '2026-10-29', dateTo: '2026-11-02', type: 'sick' };
    const refused = await call(lukas, absences.POST, { body: sick });
    expect([refused.status, refused.body.details.months.length]).toEqual([409, 2]);
    const id = (await ask({ action: 'absence_create', absence: sick, reason: 'Krankmeldung kam später' })).body.id;
    const r = await decide(id);
    expect(r.body.months.map((m: { month: number }) => m.month)).toEqual([10, 11]);
    const [oct, nov] = [await month(10), await month(11)];
    expect([oct.summary.absenceDays.sick, nov.summary.absenceDays.sick]).toEqual([2, 1]);
    expect(nov.summary.balanceStartMinutes).toBe(oct.summary.balanceEndMinutes);
    expect([oct.period!.status, nov.period!.status]).toEqual(['approved', 'approved']);
  });
  it('an employee can ask to cancel approved leave in an open month', async () => {
    const vacation = (await call(nina, absences.POST, { body: { dateFrom: '2026-12-21', dateTo: '2026-12-23', type: 'vacation', userId: lukas } })).body.absence.id;
    const id = (await ask({ action: 'absence_delete', targetId: vacation, reason: 'Urlaub verschoben' })).body.id;
    expect((await decide(id, nina)).status).toBe(200);
    expect((await b.db.query(`select deleted_at is not null as gone from zt_absences where id = $1`, [vacation])).rows).toEqual([{ gone: true }]);
  });
  it('later closed months keep their figures; the difference goes to the next open one', async () => {
    await b.entry(lukas, '2026-11-03', '08:00', '16:30', 30);
    await close(2026, 10);
    await close(2026, 11);
    const nov = (await month(11)).summary.balanceEndMinutes;
    const r = await decide(await askLonger());
    expect(r.body.laterClosed).toEqual(['November 2026']);
    expect((await month(11)).summary.balanceEndMinutes).toBe(nov);
    expect((await month(12)).summary).toMatchObject({ balanceCorrectionMinutes: 120, balanceStartMinutes: nov + 120 });
  });
  it('is part of the own data and goes with the records', async () => {
    await close(2026, 10);
    await askLonger();
    const data = await call(lukas, me.GET, { url: '/?format=json' });
    expect(data.body.correction_requests).toMatchObject([{ what: 'Buchung 6.10.2026: 08:00 – 18:30 statt 08:00 – 16:30', status: 'open', reason: 'Ausstempeln vergessen' }]);
    await b.db.query(`update zt_corrections set date_from = '2015-05-04', date_to = '2015-05-04'`);
    await runRetention(b.db, b.orgId, { id: null, email: 'system' });
    expect((await b.db.query(`select 1 from zt_corrections`)).rows).toEqual([]);
  });
});

describe('months around the change', () => {
  it('overtime of a week that ends in the next closed month reaches that month and payroll', async () => {
    for (const d of ['26', '27', '28', '29', '30']) await b.entry(lukas, `2026-10-${d}`, '08:00', '16:30', 30);
    await b.entry(lukas, '2026-11-03', '08:00', '16:30', 30);
    await close(2026, 10);
    await close(2026, 11);
    await mark(10);
    await mark(11);
    const saturday = (await ask({ action: 'entry_create', entry: entry({ date: '2026-10-31', start: '08:00', end: '16:00', breakMinutes: 0 }) })).body.id;
    const shown = (await preview(saturday)).body;
    expect(shown.months.map((m: { month: number; weekOnly: boolean }) => [m.month, m.weekOnly])).toEqual([[10, false], [11, true]]);
    expect((await decide(saturday)).body).toEqual(shown);
    const live = await evaluateMonth(b.db, await b.org(), await b.user(lukas), 2026, 11, 0, null);
    const nov = await month(11);
    expect(live.overtimeMinutes).toBeGreaterThan(0);
    expect([nov.period!.status, nov.summary.overtimeMinutes, nov.changedAfterSubmission, nov.recalculatedAfterSubmission]).toEqual(['approved', live.overtimeMinutes, false, true]);
    expect((await open()).months.find((m) => m.month === 11)!.rows).toMatchObject([{ code: '1000' }, { code: '1100', before: 0, after: live.overtimeMinutes / 60 }]);
    expect((await open()).waiting).toEqual([]);
    // another day in the middle of the month leaves November alone
    const approvedAt = nov.period!.approved_at;
    await decide(await askLonger());
    expect((await month(11)).period!.approved_at).toBe(approvedAt);
  });
  it('a booking moved over a month in between leaves that month alone', async () => {
    // June begins on a Monday, so it need not wait for May
    const sara = await b.addUser('employee', 'Sara Ruck', { trackingStart: '2026-05-01', startDate: '2026-05-01' }, nina);
    const id = await b.entry(sara, '2026-05-12', '08:00', '16:30', 30);
    await b.entry(sara, '2026-06-09', '08:00', '16:30', 30);
    for (const m of [5, 6]) await call(sara, periods.POST, { body: { action: 'submit', year: 2026, month: m, note: 'passt' } });
    const wish = { action: 'entry_update', targetId: id, entry: entry({ date: '2026-07-14' }) };
    const move = (await ask(wish, sara)).body.id;
    expect((await mails()).at(-1)!.to_email).toBe(await email(nina));
    expect((await call(nina, periods.POST, { body: { action: 'approve', gapsSeen: true, year: 2026, month: 6, userId: sara } })).status).toBe(200);
    expect(await waitingCount(b.db, await b.user(nina))).toBe(2); // May and the request
    expect((await decide(move, nina)).status).toBe(200);
  });
  it('a new opening balance is shown when an earlier month was corrected in between', async () => {
    const nov = await b.entry(lukas, '2026-11-04', '08:00', '16:30', 30);
    await close(2026, 10);
    await close(2026, 11);
    await decide(await askLonger());
    const start = (await month(11)).summary.balanceStartMinutes;
    const id = (await ask({ action: 'entry_update', targetId: nov, entry: entry({ date: '2026-11-04', end: '16:30', location: 'remote' }) })).body.id;
    expect((await preview(id)).body.months[0].differences).toContainEqual({ field: 'balanceStart', label: 'Saldo Vormonat', unit: 'min', stored: start, recalculated: start + 120 });
  });
  it('the time record keeps the notice of a new calculation, and names only changes made after closing', async () => {
    const leave = (await call(nina, absences.POST, { body: { dateFrom: '2026-10-19', dateTo: '2026-10-20', type: 'vacation', userId: lukas } })).body.absence.id;
    await decide((await ask({ action: 'absence_delete', targetId: leave })).body.id, nina);
    await call(lukas, periods.POST, { body: { action: 'submit', year: 2026, month: 10, note: 'passt' } });
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1200}' where id = $1`, [lukas]);
    await call(owner, periods.POST, { body: { action: 'approve', gapsSeen: true, year: 2026, month: 10, userId: lukas } });
    expect(await month()).toMatchObject({ recalculatedAfterSubmission: true, changedAfterSubmission: false, corrections: [] });
    await decide(await askLonger());
    expect(await month()).toMatchObject({ recalculatedAfterSubmission: true, changedAfterSubmission: true });
    expect((await month()).corrections).toHaveLength(1);
  });
  it('without the contract of the approval the preview says that the month is calculated anew', async () => {
    await close(2026, 10);
    await b.db.query(`update zt_periods set snapshot = null where user_id = $1`, [lukas]);
    await b.db.query(`update zt_users set employment = employment || '{"weeklyMinutes":1200}' where id = $1`, [lukas]);
    expect((await preview(await askLonger())).body.months[0].newTerms).toBe(true);
  });
  it('without a manager who can decide, admins get the mail', async () => {
    const [gone, demoted] = [await b.addUser('manager', 'Moni Weg'), await b.addUser('manager', 'Dora Zurück')];
    await b.db.query(`update zt_users set active = false where id = $1`, [gone]);
    for (const m of [gone, demoted]) {
      const p = await b.addUser('employee', 'Paul Probe', { trackingStart: '2026-10-01', startDate: '2026-10-01' }, m);
      await b.entry(p, '2026-10-06', '08:00', '16:30', 30);
      await call(p, periods.POST, { body: { action: 'submit', year: 2026, month: 10, note: 'passt' } });
      await b.db.query(`update zt_users set role = 'employee' where id = $1`, [demoted]);
      const before = (await mails()).length;
      expect((await ask({ action: 'entry_create', entry: entry({ date: '2026-10-07' }) }, p)).status).toBe(201);
      expect((await mails()).slice(before).map((x) => x.to_email)).toEqual([await email(owner)]);
    }
  });
  it('notes are shown to whoever decides', () => {
    const shape = { date: '2026-10-06', start: '08:00', end: '12:00', breakMinutes: 0, durationMinutes: null, type: 'work' as const, location: 'office' as const, projectId: null, note: null };
    expect(correctionNote({ before: null, change: { ...shape, note: 'Inventur' } })).toBe('Notiz: „Inventur“');
    expect(correctionNote({ before: { ...shape, note: 'alt' }, change: { ...shape, note: 'neu' } })).toBe('Notiz: „neu“ statt „alt“');
    expect(correctionNote({ before: { ...shape, note: 'alt' }, change: shape })).toBe('Notiz „alt“ entfällt');
    expect(correctionNote({ before: { ...shape, note: 'alt' }, change: null })).toBeNull();
  });
  it('shifts in an approved month point to reopening, not to a request', async () => {
    await close(2026, 10);
    const r = await call(nina, shifts.POST, { body: { action: 'upsert', shift: { userId: lukas, date: '2026-10-08', start: '08:00', end: '12:00', breakMinutes: 0, location: 'office' } } });
    expect([r.status, r.body.error]).toEqual([409, 'Oktober 2026 ist freigegeben und gesperrt. Zum Ändern muss ein Admin den Monat wieder öffnen.']);
  });
  it('the reopen dialog knows that the next closed month holds the overtime of the shared week', async () => {
    await b.entry(lukas, '2026-11-03', '08:00', '16:30', 30);
    await close(2026, 10);
    await close(2026, 11);
    expect((await call(owner, periods.GET, { url: `/?userId=${lukas}&year=2026&month=10` })).body).toMatchObject({ laterClosed: ['November 2026'], sharedWeek: { month: 'November 2026', from: '2026-10-26', to: '2026-11-01' } });
  });
});

describe('what payroll was told', () => {
  it('a corrected month shows the difference until it is handed over', async () => {
    await close(2026, 10);
    expect((await mark()).body).toEqual({ count: 1, skipped: 0 });
    expect(await open()).toEqual({ months: [], waiting: [] });
    const id = await askLonger();
    expect((await preview(id)).body.months[0].reported).toBe(true);
    await decide(id);
    const next = (await ask({ action: 'entry_create', entry: entry({ date: '2026-10-07' }) })).body.id;
    expect((await preview(next)).body.months[0].reported).toBe(true);
    await decide(next, owner, { decision: 'reject', reason: 'nein' });
    const list = (await open()).months;
    expect(list).toMatchObject([{ name: 'Lukas Eigen', month: 10, rows: [{ code: '1100', before: 0, after: 2, difference: 2, unit: 'Stunden' }] }]);
    const csv = (await (await call(lena, payroll.GET, { url: '/?year=2026&month=11&format=corrections' })).res.text()).split('\r\n');
    expect(csv.slice(1)).toEqual([`${list[0].pn};Lukas Eigen;2026-10;1100;Überstunden 50 %;2;Stunden`]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await (await call(lena, payroll.GET, { url: '/?year=2026&month=11' })).res.arrayBuffer());
    expect((wb.getWorksheet('Korrekturen')!.getRow(2).values as unknown[]).slice(3, 10)).toEqual(['2026-10', '1100', 'Überstunden 50 %', 0, 2, 2, 'Stunden']);
    const hints = (w: ExcelJS.Workbook) => JSON.stringify(w.getWorksheet('Hinweise')!.getSheetValues());
    expect(hints(wb)).not.toContain('nur eines von beiden');
    const same = new ExcelJS.Workbook();
    await same.xlsx.load(await (await call(lena, payroll.GET, { url: '/?year=2026&month=10' })).res.arrayBuffer());
    expect(hints(same)).toContain('Oktober 2026 wurde schon gemeldet und danach geändert.');
    // handed over with November
    expect((await mark(11, [{ id: list[0].id, approvedAt: list[0].approvedAt }])).body).toEqual({ count: 1, skipped: 0 });
    expect(await open()).toEqual({ months: [], waiting: [] });
    // the next correction counts from what payroll has now
    const back = (await ask({ action: 'entry_update', targetId: day, entry: entry({ end: '17:30' }) })).body.id;
    await decide(back);
    expect((await open()).months[0].rows).toMatchObject([{ before: 2, after: 1, difference: -1 }]);
  });
  it('months exported earlier, a month still open, and one approved anew since the files were made', async () => {
    await close(2026, 10);
    const [made] = await approvals();
    await b.db.query(`update zt_periods set status = 'exported', exported_at = now() where id = $1`, [made.id]); // before figures were kept
    await call(owner, periods.POST, { body: { action: 'reopen', year: 2026, month: 10, userId: lukas, reason: 'Test' } });
    expect(await open()).toMatchObject({ months: [], waiting: [{ name: 'Lukas Eigen', year: 2026, month: 10 }] });
    await call(lukas, entries.POST, { body: entry({ date: '2026-10-07', end: '12:00', breakMinutes: 0 }) });
    await call(owner, periods.POST, { body: { action: 'approve', gapsSeen: true, year: 2026, month: 10, userId: lukas } });
    expect((await open()).months[0].rows).toMatchObject([{ code: '1000', before: 8, after: 12, difference: 4 }]);
    expect((await mark(10, [made])).body).toEqual({ count: 0, skipped: 1 });
    expect((await open()).months).toHaveLength(1);
  });
  it('the mail to payroll names the corrections and settles them; a change without effect is settled silently', async () => {
    await close(2026, 10);
    await mark();
    await decide(await askLonger());
    await b.entry(lukas, '2026-11-03', '08:00', '16:30', 30);
    const r = await call(lena, send.POST, { body: { year: 2026, month: 11, includeJournals: false } });
    expect([r.status, r.body.exported]).toEqual([200, 1]);
    expect((await open()).months).toEqual([]);
    await decide((await ask({ action: 'entry_update', targetId: day, entry: entry({ location: 'remote' }) })).body.id);
    expect((await open()).months.map((m) => m.rows.map((x) => x.code))).toEqual([['3000']]);
    await decide((await ask({ action: 'entry_update', targetId: day, entry: entry() })).body.id);
    expect((await open()).months.map((m) => m.rows)).toEqual([[]]);
  });
});
