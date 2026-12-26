import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as single from '@/app/api/absences/[id]/route';
import * as periods from '@/app/api/periods/route';
import * as corrections from '@/app/api/corrections/route';
import * as ownData from '@/app/api/me/export/route';
import { addDays, eachDay, isoWeekday, toISODate, weekStart } from '@/domain/time';
import { DEFAULT_OVERTIME } from '@/domain/settlement';
import { fmtDate, timeOffParts } from '@/lib/format';
import { correctionMail, isPrivate, type CorrectionRow } from '@/lib/correction-store';
import { de } from '@/i18n/core';
import { savedText, type Saved } from '@/lib/absence-text';
import { getLastMails } from '@/lib/mail';
import { timeOffAccount } from '@/lib/time-off';

let b: Bench;
let nina: string;
let max: string;
const today = toISODate(new Date(), 'Europe/Vienna');
/** A Monday far enough ahead, in a week without a holiday. */
const MON = '2027-03-01';
beforeAll(async () => {
  b = await createBench();
  nina = await b.addUser('manager', 'Nina Lead');
  max = await b.addUser('employee', 'Max Muster', { trackingStart: today, openingBalanceMinutes: 1200, startDate: '2026-01-01' }, nina);
});
afterAll(async () => b.close());
beforeEach(async () => {
  for (const t of ['zt_absences', 'zt_mail_log', 'zt_shifts']) await b.db.query(`delete from ${t}`);
  await b.db.query(`update zt_orgs set settings = settings - 'overtimeAccount'`);
});

const ask = async (type: string, from: string, to = from, more: object = {}) => {
  await b.as(max);
  const r = await b.call(absences.POST, { body: { type, dateFrom: from, dateTo: to, ...more } });
  expect([r.status, r.body.error]).toEqual([201, undefined]);
  return r.body as { absence: { id: string }; time: number | null; told?: boolean; unfilled?: number };
};
const decide = async (id: string, body: object) => {
  await b.as(nina);
  return b.call(single.PATCH, { method: 'PATCH', params: { id }, body });
};
const mails = async () => (await b.db.query<{ to_email: string; template: string; subject: string }>(`select to_email, template, subject from zt_mail_log order by created_at, id`)).rows;
const mailOf = async (id: string) => (await b.user(id)).email;

describe('days that are free anyway', () => {
  it('says so to the person and to whoever decides, but not for sick leave', async () => {
    const text = 'Diese Tage sind laut Vertrag, Dienstplan oder Feiertag ohnehin frei.';
    const [SAT, SUN] = [addDays(MON, 5), addDays(MON, 6)];
    const free = await ask('vacation', SAT, SUN);
    expect(savedText(free as unknown as Saved, de)).toContain(text);
    expect(getLastMails()[0].text).toContain(text);
    const some = await ask('vacation', MON, addDays(MON, 1));
    expect(savedText(some as unknown as Saved, de)).not.toContain(text);
    expect(getLastMails()[0].text).not.toContain(text);
    expect(savedText((await ask('sick', SAT)) as unknown as Saved, de)).not.toContain(text);
  });
});

describe('sick leave', () => {
  it('is told to the manager without a shift too, and the mail does not say why somebody is away', async () => {
    expect(await ask('sick', MON, addDays(MON, 1))).toMatchObject({ told: true });
    const sent = await mails();
    expect(sent.map((m) => [m.to_email, m.template])).toEqual([[await mailOf(nina), 'absence_reported']]);
    expect(sent[0].subject).not.toMatch(/krank/i);
  });

  it('half a day too; entered by the manager nobody is told', async () => {
    await ask('sick', MON, MON, { halfDay: true });
    expect(await mails()).toHaveLength(1);
    await b.as(nina);
    const r = await b.call(absences.POST, { body: { type: 'sick', dateFrom: addDays(MON, 2), dateTo: addDays(MON, 2), userId: max } });
    expect([r.status, r.body.told]).toEqual([201, undefined]);
    expect(await mails()).toHaveLength(1);
  });

  it('says when no mail reached anybody', async () => {
    await b.db.query(`update zt_users set active = false where id = $1`, [nina]);
    const r = await ask('sick', MON);
    await b.db.query(`update zt_users set active = true where id = $1`, [nina]);
    expect(r.told).toBe(false);
  });
});

describe('what mails say', () => {
  it('care leave and corrections about sick leave stay "Abwesenheit"', async () => {
    await ask('care_leave', MON, MON, { note: 'Kind hat Fieber' });
    await b.as(max);
    await b.call(corrections.POST, { body: { action: 'absence_create', absence: { type: 'sick', dateFrom: '2026-11-10', dateTo: '2026-11-10', halfDay: false, note: null }, reason: 'war krank' } });
    for (const m of await mails()) expect(m.subject).not.toMatch(/krank|pflege/i);
    const row = { action: 'absence_create', before: null, change: { type: 'sick', dateFrom: MON, dateTo: MON, halfDay: false, note: null } } as unknown as CorrectionRow;
    expect(correctionMail(row)).toBe('Abwesenheit 1.3.2027 eintragen');
    expect(isPrivate(row)).toBe(true);
    expect(isPrivate({ ...row, change: { ...row.change, type: 'vacation' } } as unknown as CorrectionRow)).toBe(false);
  });
});

describe('a decision', () => {
  it('against a request needs a reason, which the person sees and which goes with an approval', async () => {
    const { absence } = await ask('vacation', MON, addDays(MON, 4));
    for (const body of [{ status: 'rejected' }, { status: 'rejected', reason: '  ' }]) expect((await decide(absence.id, body)).status).toBe(400);
    expect((await decide(absence.id, { status: 'rejected', reason: ' Inventur ' })).status).toBe(200);
    const note = async () => (await b.db.query<{ status: string; decision_note: string | null }>(`select status, decision_note from zt_absences where id = $1`, [absence.id])).rows[0];
    expect(await note()).toEqual({ status: 'rejected', decision_note: 'Inventur' });
    expect((await mails()).map((m) => [m.to_email, m.template])).toEqual([[await mailOf(nina), 'absence_request'], [await mailOf(max), 'absence_decision']]);
    await b.as(max);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await (await b.call(ownData.GET, { method: 'GET', url: '/x?format=xlsx' })).res.arrayBuffer());
    expect((wb.getWorksheet('Abwesenheiten')!.getRow(2).values as unknown[]).at(-1)).toBe('Inventur');
    expect((await decide(absence.id, { status: 'approved', reason: 'egal' })).status).toBe(200);
    expect(await note()).toEqual({ status: 'approved', decision_note: null });
  });

  it('is made with a reason, not by taking the request out; the person may still withdraw it', async () => {
    const { absence } = await ask('vacation', MON);
    await b.as(nina);
    expect((await b.call(single.DELETE, { method: 'DELETE', params: { id: absence.id } })).status).toBe(409);
    await b.as(max);
    expect((await b.call(single.DELETE, { method: 'DELETE', params: { id: absence.id } })).status).toBe(200);
  });

  it('days off that somebody else takes out are told, past ones and own ones are not', async () => {
    const { absence } = await ask('vacation', MON);
    await decide(absence.id, { status: 'approved' });
    await b.db.query(`delete from zt_mail_log`);
    expect((await b.call(single.DELETE, { method: 'DELETE', params: { id: absence.id } })).status).toBe(200);
    expect((await mails()).map((m) => m.subject)).toEqual([expect.stringMatching(/Urlaub entfernt/)]);
    const own = await ask('vacation', MON);
    await b.db.query(`delete from zt_mail_log`);
    await b.as(max);
    expect((await b.call(single.DELETE, { method: 'DELETE', params: { id: own.absence.id } })).status).toBe(200);
    expect(await mails()).toEqual([]);
  });
});

describe('time off in lieu', () => {
  const account = async () => timeOffAccount(b.db, await b.org(), await b.user(max), today);

  it('takes everything into account that is already planned, whatever month it is in', async () => {
    expect(await account()).toEqual({ now: 1200, asOf: addDays(today, -1), ahead: 0, settled: 0, left: 1200 });
    expect((await ask('time_comp', MON)).time).toBe(720);
    expect((await ask('time_comp', addDays(MON, 1), addDays(MON, 1), { halfDay: true })).time).toBe(480);
    // weekends and holidays take nothing
    expect((await ask('time_comp', addDays(MON, 5), addDays(MON, 7))).time).toBe(0);
    expect(timeOffParts((await account())!)).toBe(`Zeitkonto mit Stand ${fmtDate(addDays(today, -1))}: 20:00 h. Zeitausgleich, eingetragen oder beantragt: 20:00 h. Es bleiben 0:00 h.`);
    const { absence, time } = await ask('time_comp', addDays(MON, 8));
    expect(time).toBe(-480);
    await decide(absence.id, { status: 'rejected', reason: 'zu viel' });
    expect((await account())!.left).toBe(0);
  });

  it('other absences have no such figure, and neither have people without a time account', async () => {
    expect((await ask('vacation', MON)).time).toBeNull();
    const boss = await b.addUser('admin', 'Bernd Boss', { recordsTime: false });
    expect(await timeOffAccount(b.db, await b.org(), await b.user(boss), today)).toBeNull();
  });

  it('counts overtime of this month that will be paid as gone', async () => {
    const monday = weekStart(today);
    const days = [...eachDay(addDays(monday, -7), addDays(today, -1))].filter((d) => isoWeekday(d) <= 5 && d.startsWith(today.slice(0, 7)));
    const id = await b.addUser('employee', 'Ulla Über', { trackingStart: `${today.slice(0, 7)}-01`, openingBalanceMinutes: 6000 }, nina);
    for (const d of days) await b.entry(id, d, '08:00', '18:30', 30);
    const of = async () => (await timeOffAccount(b.db, await b.org(), await b.user(id), today))!;
    const before = await of();
    await b.db.query(`update zt_orgs set settings = settings || jsonb_build_object('overtimeAccount', $1::jsonb)`, [JSON.stringify({ ...DEFAULT_OVERTIME, from: today.slice(0, 7) })]);
    const after = await of();
    expect(after.now).toBe(before.now);
    expect(after.left).toBe(before.left + after.settled);
    if (days.length) expect(after.settled).toBeLessThan(0);
  });

  describe('in special cases', () => {
    const of = async (id: string, on: string) => (await timeOffAccount(b.db, await b.org(), await b.user(id), on))!;
    const absent = async (id: string, from: string, to: string, status: string) =>
      (await b.db.query<{ id: string }>(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'time_comp',$5) returning id`, [b.orgId, id, from, to, status])).rows[0].id;

    it('overtime of today changes nothing before the hours are in the account', async () => {
      await b.db.query(`update zt_orgs set settings = settings || jsonb_build_object('overtimeAccount', $1::jsonb)`, [JSON.stringify({ ...DEFAULT_OVERTIME, from: '2026-09' })]);
      const id = await b.addUser('employee', 'Tom Heute', { trackingStart: '2026-09-09', openingBalanceMinutes: 0, startDate: '2026-09-01' }, nina);
      await b.entry(id, '2026-09-09', '08:00', '19:30', 30);
      expect(await of(id, '2026-09-09')).toMatchObject({ now: 0, settled: 0, left: 0 });
      const next = await of(id, '2026-09-10');
      expect(next.settled).toBeLessThan(0);
      expect(next.left).toBe(next.now + next.settled);
    });

    it('days before the account starts take nothing', async () => {
      const id = await b.addUser('employee', 'Sina Später', { trackingStart: '2027-04-01', openingBalanceMinutes: 1200, startDate: '2026-01-01' }, nina);
      await absent(id, '2027-03-15', '2027-03-16', 'approved');
      expect(await of(id, '2027-03-10')).toEqual({ now: 1200, asOf: '2027-03-31', ahead: 0, settled: 0, left: 1200 });
      await absent(id, '2027-04-05', '2027-04-06', 'approved');
      expect((await of(id, '2027-03-10')).left).toBe(1200 - 960 + 0);
    });

    it('an approved month counts to its end, with what an earlier one that was opened again brings', async () => {
      const id = await b.addUser('employee', 'Frida Frei', { trackingStart: '2026-09-01', openingBalanceMinutes: 0, startDate: '2026-01-01' }, nina);
      const admin = await b.addUser('admin', 'Ada Amt');
      await b.as(admin);
      const act = async (action: string, month: number) => expect((await b.call(periods.POST, { body: { action, gapsSeen: true, year: 2026, month, userId: id, reason: 'Test', note: 'Test' } })).status).toBe(200);
      for (const m of [9, 10]) for (const a of ['submit', 'approve']) await act(a, m);
      const before = await of(id, '2026-10-15');
      expect(before).toMatchObject({ asOf: '2026-10-31', settled: 0 });
      await act('reopen', 9);
      await b.entry(id, '2026-09-05', '08:00', '18:00', 0); // a Saturday
      expect((await of(id, '2026-10-15')).now).toBe(before.now + 600);
    });

    it('a request for a past day takes the same before and after it is granted, also in a week that ends in the next month', async () => {
      await b.db.query(`update zt_orgs set settings = settings || jsonb_build_object('overtimeAccount', $1::jsonb)`, [JSON.stringify({ ...DEFAULT_OVERTIME, extra: 'pay', from: '2026-09' })]);
      const cases: Array<[string, string, string[], string[]]> = [
        ['2026-09-18', '2026-09-17', ['2026-09-14', '2026-09-15', '2026-09-16'], ['2026-09-18']],
        ['2026-10-05', '2026-09-30', ['2026-09-28', '2026-09-29', '2026-10-01', '2026-10-02'], []],
      ];
      for (const [i, [on, off, worked, late]] of cases.entries()) {
        const id = await b.addUser('employee', `Tina Teilzeit ${i}`, { weeklyMinutes: 1800, trackingStart: '2026-09-14', openingBalanceMinutes: 1200, startDate: '2026-01-01' }, nina);
        for (const d of [...worked, ...late]) await b.entry(id, d, '08:00', '16:00', 0);
        const request = await absent(id, off, off, 'requested');
        const asked = await of(id, on);
        await b.db.query(`update zt_absences set status = 'approved' where id = $1`, [request]);
        expect((await of(id, on)).left, on).toBe(asked.left);
      }
    });

    it('a request for a day without a shift takes what granting it will take', async () => {
      const id = await b.addUser('employee', 'Rosa Roster', { trackingStart: '2026-09-01', openingBalanceMinutes: 1200, startDate: '2026-01-01', targetMode: 'plan' }, nina);
      const plain = await b.addUser('employee', 'Vera Vertrag', { trackingStart: '2026-09-14', openingBalanceMinutes: 1200, startDate: '2026-01-01' }, nina);
      for (const u of [id, plain]) {
        const request = await absent(u, '2026-09-14', '2026-09-14', 'requested');
        const asked = await of(u, '2026-09-18');
        await b.db.query(`update zt_absences set status = 'approved' where id = $1`, [request]);
        expect((await of(u, '2026-09-18')).left).toBe(asked.left);
      }
      expect((await of(id, '2026-09-18')).left).toBe(720);
    });
  });
});

describe('somebody without a manager', () => {
  it('is not told to call one', async () => {
    const boss = await b.addUser('owner', 'Otto Alleine', { recordsTime: true });
    await b.db.query(`update zt_users set active = false where org_id = $1 and id <> $2`, [b.orgId, boss]);
    await b.as(boss);
    const r = await b.call(absences.POST, { body: { type: 'sick', dateFrom: MON, dateTo: MON } });
    expect(r.status).toBe(201);
    expect(r.body).not.toHaveProperty('told');
  });
});
