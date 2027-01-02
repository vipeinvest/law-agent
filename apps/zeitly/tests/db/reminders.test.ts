import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as orgApi from '@/app/api/admin/org/route';
import * as periods from '@/app/api/periods/route';
import * as remindersApi from '@/app/api/internal/reminders/route';
import * as mail from '@/lib/mail';
import { remindAll } from '@/lib/reminders';

/** The app reminds by itself when the company wants it: once a week, on a working day, only of what is open. */
const lastMails = mail.getLastMails();
let b: Bench;
let boss: string, lea: string, tom: string;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const run = async () => (await remindAll(b.db)).sent;
const names = () => lastMails.map((m) => m.text.match(/^Hallo (\S+),/)![1]).sort();
const textFor = (name: string) => lastMails.find((m) => m.text.startsWith(`Hallo ${name},`))!.text;
const on = (value: boolean) => b.call(orgApi.PATCH, { body: { autoRemind: value } });
const workdays = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = new Date(from); d <= new Date(to); d = new Date(d.getTime() + 86400000)) if (![0, 6].includes(d.getUTCDay())) out.push(d.toISOString().slice(0, 10));
  return out;
};
const submitted = (id: string, month: number) => b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,$3,'submitted')`, [b.orgId, id, month]);
const absence = (id: string, from: string, to: string) => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'sick','approved')`, [b.orgId, id, from, to]);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-16T05:50:00Z') });
  b = await createBench();
  const start = { startDate: '2026-10-01', trackingStart: '2026-10-01' };
  boss = await b.addUser('owner', 'Olga Oben', { recordsTime: false });
  lea = await b.addUser('employee', 'Lea Lücke', start, boss);
  tom = await b.addUser('employee', 'Tom Teilzeit', { ...start, workDays: [3, 4, 5], weeklyMinutes: 1440 }, boss);
  await b.db.query(`update zt_users set invited_at = now()`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_time_entries', 'zt_absences', 'zt_periods', 'zt_rate_limits', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  lastMails.length = 0;
  at('2026-11-16T05:50:00Z'); // Monday
  await b.as(boss);
  await on(true);
  for (const id of [lea, tom]) await submitted(id, 10);
  // both have worked everything but Thursday the 12th
  for (const d of workdays('2026-11-02', '2026-11-13').filter((x) => x !== '2026-11-12')) {
    await b.entry(lea, d, '08:00', '16:30', 30);
    if (new Date(d).getUTCDay() >= 3) await b.entry(tom, d, '08:00', '16:30', 30);
  }
});

describe('automatic reminders', () => {
  it('go out once a week, to each on the first own working day', async () => {
    expect(await run()).toBe(1);
    expect(names()).toEqual(['Lea']);
    expect(textFor('Lea')).toContain('An diesem Tag fehlen Zeiten oder eine Abwesenheit:\nDo, 12.11.2026');
    expect(textFor('Lea')).toContain('/app/monat?m=2026-11');
    expect(textFor('Lea')).toMatch(/Viele Grüße\nProbe GmbH$/);
    expect(await run()).toBe(0);
    // Monday itself has no booking now, which is something for the next week
    at('2026-11-17T05:50:00Z');
    expect(await run()).toBe(0);
    at('2026-11-18T05:50:00Z');
    expect(await run()).toBe(1);
    expect(names()).toEqual(['Lea', 'Tom']);
    at('2026-11-23T05:50:00Z');
    await b.db.query(`update zt_rate_limits set resets_at = resets_at - interval '7 days'`); // the database has its own clock
    lastMails.length = 0;
    expect(await run()).toBe(1);
    expect(textFor('Lea')).toMatch(/An diesen Tagen[^]*Do, 12\.11\.2026\nMo, 16\.11\.2026/);
    const { rows } = await b.db.query<{ n: number }>(`select count(*)::int as n from zt_audit_log where action = 'period.auto_remind'`);
    expect(rows[0].n).toBe(3);
  });

  it('wait while somebody is away, on holidays, and after a mail from the manager', async () => {
    await absence(lea, '2026-11-16', '2026-11-17');
    expect(await run()).toBe(0);
    at('2026-11-18T05:50:00Z');
    expect(await run()).toBe(2);
    await b.db.query(`delete from zt_rate_limits`);
    at('2026-12-08T05:50:00Z'); // holiday
    expect(await run()).toBe(0);
    await b.db.query(`delete from zt_absences`);
    at('2026-11-16T05:50:00Z');
    expect((await b.call(periods.POST, { body: { action: 'remind', userId: lea, year: 2026, month: 11 } })).status).toBe(200);
    expect(await run()).toBe(0);
  });

  it('name the month before that nobody has handed in, and say nothing when all is done', async () => {
    await b.entry(lea, '2026-11-12', '08:00', '16:30', 30);
    expect(await run()).toBe(0);
    for (const d of workdays('2026-11-16', '2026-11-30')) await b.entry(lea, d, '08:00', '16:30', 30);
    at('2026-12-01T05:50:00Z');
    expect(await run()).toBe(1);
    expect(textFor('Lea')).toContain('Der Monat November 2026 ist noch nicht eingereicht.');
    expect(textFor('Lea')).not.toContain('fehlen Zeiten');
    expect(textFor('Lea')).toContain('/app/monat?m=2026-11');
  });

  it('only look at the first working day: what comes up later has time until the next week', async () => {
    await b.entry(lea, '2026-11-12', '08:00', '16:30', 30);
    expect(await run()).toBe(0);
    await b.db.query(`delete from zt_time_entries where user_id = $1 and date = '2026-11-12'`, [lea]);
    at('2026-11-17T05:50:00Z');
    expect(await run()).toBe(0);
    at('2026-11-23T05:50:00Z');
    expect(await run()).toBe(1);
  });

  it('a mail from the manager counts for this week, a failed one does not', async () => {
    expect((await b.call(periods.POST, { body: { action: 'remind', userId: lea, year: 2026, month: 11 } })).status).toBe(200);
    expect(await run()).toBe(0);
    await b.db.query(`update zt_rate_limits set resets_at = now() - interval '1 minute' where key like 'remind:%'`); // a day later
    at('2026-11-17T05:50:00Z');
    expect(await run()).toBe(0);
    await b.db.query(`delete from zt_rate_limits`);
    const send = vi.spyOn(mail, 'sendMail').mockRejectedValueOnce(new Error('no database')).mockResolvedValueOnce({ ok: false } as Awaited<ReturnType<typeof mail.sendMail>>);
    for (const expected of [{ sent: 0, failed: 1 }, { sent: 0, failed: 1 }, { sent: 1, failed: 0 }]) expect(await remindAll(b.db)).toEqual(expected);
    send.mockRestore();
  });

  it('go by the roster for whoever works by it, and leave out payroll and people without an invitation', async () => {
    const start = { startDate: '2026-10-01', trackingStart: '2026-10-01' };
    const rita = await b.addUser('employee', 'Rita Roster', { ...start, targetMode: 'plan' }, boss);
    const paul = await b.addUser('payroll', 'Paul Payroll', start);
    await b.addUser('employee', 'Nora Neu', start, boss);
    await b.db.query(`update zt_users set invited_at = now() where id = any($1::uuid[])`, [[rita, paul]]);
    await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) select $1, $2, d, '08:00', '16:30', 30, 'office', 'published' from unnest($3::date[]) d`, [b.orgId, rita, ['2026-11-11', '2026-11-21']]);
    expect(await run()).toBe(1);
    at('2026-11-21T05:50:00Z'); // Saturday, the first shift of the week
    expect(await run()).toBe(1);
    expect(names()).toEqual(['Lea', 'Rita']);
    expect(textFor('Rita')).toContain('Mi, 11.11.2026');
    await b.db.query(`update zt_users set active = false where org_id = $1 and name in ('Rita Roster', 'Paul Payroll', 'Nora Neu')`, [b.orgId]);
  });

  it('two runs at the same moment send one mail', async () => {
    expect((await Promise.all([run(), run()])).sort()).toEqual([0, 1]);
  });

  it('need the setting, an address and an active person', async () => {
    await on(false);
    expect(await run()).toBe(0);
    await on(true);
    const [email] = (await b.db.query<{ email: string }>(`select email from zt_users where id = $1`, [lea])).rows;
    await b.db.query(`update zt_users set email = null where id = $1`, [lea]);
    expect(await run()).toBe(0);
    await b.db.query(`update zt_users set email = $2, active = false where id = $1`, [lea, email.email]);
    expect(await run()).toBe(0);
    await b.db.query(`update zt_users set active = true where id = $1`, [lea]);
  });

  it('only the operator can start them', async () => {
    expect((await b.call(remindersApi.POST)).status).not.toBe(200);
    expect(lastMails).toEqual([]);
  });
});
