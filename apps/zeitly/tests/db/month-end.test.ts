import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as periods from '@/app/api/periods/route';
import * as send from '@/app/api/export/send/route';
import * as users from '@/app/api/admin/users/route';
import * as orgRoute from '@/app/api/admin/org/route';

/** Closing a month: days without times are seen by whoever approves and by payroll, and clean months nobody handed in go together. */
let b: Bench;
let owner: string;
let manager: string;
let gap: string;
let clean: string;
const workdays = Array.from({ length: 31 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`).filter((d) => ![0, 6].includes(new Date(d).getUTCDay()) && d !== '2026-10-26');
const work = async (id: string, days: string[]) => {
  for (const d of days) await b.entry(id, d, '08:00', '16:30', 30);
};
const period = (body: object) => b.call(periods.POST, { body: { year: 2026, month: 10, ...body } });
const ref = (userId: string) => ({ userId, year: 2026, month: 10 });
const statusOf = async (id: string) => (await b.db.query<{ status: string }>(`select status from zt_periods where user_id = $1`, [id])).rows[0]?.status;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-02T09:00:00Z') });
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
  manager = await b.addUser('manager', 'Nina Leitung', {}, owner);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  gap = await b.addUser('employee', 'Lukas Lücke', {}, manager);
  clean = await b.addUser('employee', 'Tobias Ganz', {}, manager);
  await work(gap, workdays.slice(2));
  await work(clean, workdays);
  await b.as(manager);
});

it('names the days without times before a month is approved, and payroll reads them too', async () => {
  const first = await period({ action: 'approve', userId: gap });
  expect([first.status, first.body.details]).toEqual([422, { missing: ['2026-10-01', '2026-10-02'] }]);
  expect(await statusOf(gap)).toBeUndefined();
  expect((await period({ action: 'approve', userId: gap, gapsSeen: true })).status).toBe(200);
  expect((await b.db.query<{ after: { missing: string[] } }>(`select after from zt_audit_log where action = 'period.approve' order by at desc limit 1`)).rows[0].after.missing).toEqual(['2026-10-01', '2026-10-02']);
  await b.as(owner);
  const mail = await b.call(send.POST, { body: { year: 2026, month: 10, to: 'lohn@test.at', includeJournals: false, markExported: false } });
  expect(mail.status).toBe(200);
  const { getLastMails } = await import('@/lib/mail');
  const text = getLastMails()[0].text;
  expect(text.split('\n').find((l) => l.includes('Lukas Lücke'))).toMatch(/\[2 Tage ohne Zeiten: [^\]]*0?1\.10\.?, 0?2\.10\.?\]/);
  expect(text.split('\n').find((l) => l.includes('Tobias Ganz'))).not.toContain('ohne Zeiten');
});

it('keeps the address of payroll for the next months if the office asks for it, and only then', async () => {
  const to = (address: string, remember?: boolean) => b.call(send.POST, { body: { year: 2026, month: 10, to: address, includeJournals: false, markExported: false, remember } });
  const kept = async () => (await b.db.query<{ payroll_email: string | null }>(`select payroll_email from zt_orgs where id = $1`, [b.orgId])).rows[0].payroll_email;
  const before = await kept();
  expect((await to('lohn@kanzlei.test', true)).status).toBe(200); // a manager may send, the setting is not theirs
  expect(await kept()).toBe(before);
  await b.as(owner);
  await to('einmal@kanzlei.test');
  expect(await kept()).toBe(before);
  await to('lohn@kanzlei.test', true);
  expect(await kept()).toBe('lohn@kanzlei.test');
  expect((await b.db.query<{ after: object }>(`select after from zt_audit_log where action = 'org.update' order by id desc limit 1`)).rows[0].after).toEqual({ payrollEmail: 'lohn@kanzlei.test' });
  await b.db.query(`update zt_orgs set payroll_email = $2 where id = $1`, [b.orgId, before]);
});

it('approves clean months nobody handed in together, and leaves the others alone', async () => {
  const asked = await b.addUser('employee', 'Ada Antrag', {}, manager);
  await work(asked, workdays);
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-10-05','2026-10-05','vacation','requested')`, [b.orgId, asked]);
  const handedIn = await b.addUser('employee', 'Eva Fertig', {}, manager);
  await work(handedIn, workdays);
  await b.as(handedIn);
  expect((await period({ action: 'submit' })).status).toBe(200);
  await b.as(manager);
  const { results } = (await period({ action: 'approve_clean', which: 'open', items: [gap, clean, asked, handedIn, manager].map(ref) })).body as { results: Array<{ userId: string; error?: string }> };
  const error = (id: string) => results.find((r) => r.userId === id)!.error;
  expect(error(clean)).toBeUndefined();
  expect(error(gap)).toContain('2 Tage ohne Zeiten');
  expect(error(asked)).toContain('offenen Antrag');
  expect(error(handedIn)).toContain('inzwischen eingereicht');
  expect(error(manager)).toBe('Eigener Monat.');
  expect([await statusOf(clean), await statusOf(gap), await statusOf(handedIn)]).toEqual(['approved', undefined, 'submitted']);
  // reopened to correct something, or without a single booking: somebody has to look at it
  await b.as(owner);
  expect((await period({ action: 'reopen', userId: clean, reason: 'Zeiten am 5. sind falsch' })).status).toBe(200);
  const nobody = await b.addUser('employee', 'Nora Niemand', { targetMode: 'plan' }, manager);
  await b.as(manager);
  // a contract of 38,5 hours by the roster, and nobody made one: all of it would be plus
  const free = await b.addUser('employee', 'Fred Freiplan', { targetMode: 'plan' }, manager);
  await work(free, ['2026-10-06', '2026-10-07']);
  const short = await b.addUser('employee', 'Kurt Kurzfristig', { targetMode: 'plan' }, manager);
  await work(short, ['2026-10-06']);
  await b.as(manager);
  const byRoster = (await period({ action: 'approve_clean', which: 'open', items: [free, short].map(ref) })).body.results.map((r: { error?: string }) => r.error);
  expect(byRoster).toEqual(['Bitte einzeln prüfen: 2 Tage ohne Dienstplan gearbeitet.', undefined]);
  const again = (await period({ action: 'approve_clean', which: 'open', items: [clean, nobody].map(ref) })).body.results.map((r: { error?: string }) => r.error);
  expect(again).toEqual(['Bitte einzeln prüfen: wieder geöffnet.', 'Bitte einzeln prüfen: keine Buchungen.']);
  expect((await period({ action: 'approve', userId: clean })).status).toBe(200);
  // the other way round nothing that was not handed in slips through
  const wrong = (await period({ action: 'approve_clean', items: [ref(gap)] })).body.results[0].error;
  expect(wrong).toContain('nicht mehr eingereicht');
  // a month that still runs is nobody's to close in one go
  const now = (await b.call(periods.POST, { body: { action: 'approve_clean', which: 'open', items: [{ userId: clean, year: 2026, month: 11 }] } })).body.results[0].error;
  expect(now).toContain('noch nicht vorbei');
});

it('keeps the hours of each weekday for the company and for a person, when they make up the week', async () => {
  await b.as(owner);
  const day = { 1: 510, 2: 510, 3: 510, 4: 510, 5: 270 };
  expect((await b.call(orgRoute.PATCH, { body: { rules: { normalWeeklyMinutes: 2310, defaultDayHours: day } } })).status).toBe(200);
  expect((await b.org()).settings.defaultDayHours).toEqual(day);
  const person = (dailyPattern: object, email: string) => b.call(users.POST, { body: { name: 'Mia Monteur', email, role: 'employee', employment: { ...{ weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], vacationDaysPerYear: 25, recordMode: 'full', gleitzeit: false, allIn: false, openingBalanceMinutes: 0 }, dailyPattern } } });
  expect((await person({ ...day, 5: 300 }, 'a@test.at')).status).toBe(400);
  const ok = await person(day, 'b@test.at');
  expect([ok.status, ok.body.user?.employment.dailyPattern]).toEqual([201, day]);
  await b.call(orgRoute.PATCH, { body: { rules: { normalWeeklyMinutes: 2400, defaultDayHours: null } } });
});
