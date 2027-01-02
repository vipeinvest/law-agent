/** Whoever does payroll hears once per company and month that everything is approved. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { addOrg, addUser, openTestDb } from '../support/app';
import type { Db } from '@/db/client';
import type { Session } from '@/lib/auth';
import { getLastMails } from '@/lib/mail';
import { mailReady } from '@/lib/payroll-ready';
import { approvePeriod, reopenPeriod, submitPeriod } from '@/lib/periods';

vi.setConfig({ testTimeout: 30_000 });
const OFFICE = 'lohn@kanzlei.at';
const EMP = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, allIn: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, startDate: '2026-11-01' };
let db: Db;
interface Firm { org: string; owner: string; office: string; people: string[] }
let a: Firm, b: Firm;

async function firm(slug: string, name: string): Promise<Firm> {
  const org = await addOrg(db, slug);
  await db.query(`update zt_orgs set name = $2 where id = $1`, [org, name]);
  const f: Firm = { org, owner: await addUser(db, org, `chef@${slug}.at`, { role: 'owner', employment: { ...EMP, recordsTime: false } }), office: await addUser(db, org, OFFICE, { role: 'payroll', employment: { recordsTime: false } }), people: [] };
  for (let i = 0; i < 2; i++) f.people.push(await addUser(db, org, `p${i}@${slug}.at`, { name: `Person ${i}`, employment: EMP }));
  await db.query(`update zt_users set last_login_at = now() where org_id = $1`, [org]);
  return f;
}
const session = async (user: string): Promise<Session> => {
  const u = (await db.query<any>(`select * from zt_users where id = $1`, [user])).rows[0];
  return { user: u, org: (await db.query<any>(`select * from zt_orgs where id = $1`, [u.org_id])).rows[0], sessionId: 'test', confirmedEmail: u.email };
};
async function approve(f: Firm, people = f.people) {
  const s = await session(f.owner);
  for (const p of people) {
    await submitPeriod(db, s, { id: f.owner, email: null }, 2026, 11, 'ok', p);
    await approvePeriod(db, s, { id: f.owner, email: null }, p, 2026, 11);
  }
}
let seen = 0;
/** Sent since the last look, the first one first. */
const news = () => {
  const all = [...getLastMails()].reverse();
  const out = all.slice(seen);
  seen = all.length;
  return out;
};
const at = (time: string) => vi.setSystemTime(new Date(time));

beforeAll(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-10T06:00:00Z'), toFake: ['Date'] });
  db = await openTestDb();
});
afterAll(async () => {
  vi.useRealTimers();
  await db.close();
});
beforeEach(async () => {
  at('2026-12-10T06:00:00Z');
  await db.exec(`delete from zt_orgs; delete from zt_audit_log; delete from zt_rate_limits`);
  news();
  a = await firm('alpha', 'Alpha Bau');
  b = await firm('beta', 'Bäckerei Ölz');
});

it('comes once per company, one mail for all that are ready, with what the others lack', async () => {
  await approve(a, [a.people[0]]);
  expect(await mailReady(db)).toEqual({ sent: 0, failed: 0 });
  await approve(a, [a.people[1]]);
  await approve(b, [b.people[0]]);
  expect(await mailReady(db)).toEqual({ sent: 1, failed: 0 });
  const [first, ...more] = news();
  expect(more).toEqual([]);
  expect([first].map((m) => [m.to, m.subject])).toEqual([[OFFICE, 'November 2026: fertig für die Lohnverrechnung']]);
  expect(first.text).toContain('ist jetzt für alle freigegeben bei:\nAlpha Bau: 2 Personen\n\nDie übrigen Firmen:\nBäckerei Ölz: 1 von 2 Personen freigegeben');
  expect(first.text).toContain('/firmen?m=2026-11');
  expect(await mailReady(db)).toEqual({ sent: 0, failed: 0 });
  await approve(b, [b.people[1]]);
  expect(await mailReady(db)).toEqual({ sent: 1, failed: 0 });
  expect(news()[0].text).toContain('bei:\nBäckerei Ölz: 2 Personen\n\nSchon gemeldet und noch nicht übernommen:\nAlpha Bau: 2 Personen');
  // opened and approved again: that is a correction, and no second message
  await reopenPeriod(db, await session(a.owner), { id: a.owner, email: null }, a.people[0], 2026, 11, 'Zeiten fehlen');
  await approve(a, [a.people[0]]);
  expect(await mailReady(db)).toEqual({ sent: 0, failed: 0 });
  expect((await db.query<{ org_id: string }>(`select org_id from zt_audit_log where action = 'payroll.ready' order by at`)).rows.map((r) => r.org_id)).toEqual([a.org, b.org]);
});

it('one company: its name in the subject and the way to its files', async () => {
  await db.query(`delete from zt_users where id = $1`, [b.office]);
  await approve(a);
  await mailReady(db);
  const [mail] = news();
  expect([mail.to, mail.subject]).toEqual([OFFICE, 'Alpha Bau: November 2026 ist fertig für die Lohnverrechnung']);
  expect(mail.text).toContain('/admin/export?m=2026-11');
});

it('approved on the last day of the next month, it is still announced', async () => {
  at('2026-12-31T15:00:00Z');
  await approve(a);
  // the database has its own clock, which a test cannot move on a real server
  const ago = (days: number) => db.query(`update zt_periods set approved_at = now() - ($2 || ' days')::interval where org_id = $1`, [a.org, String(days)]);
  at('2027-01-04T06:00:00Z');
  await ago(4);
  expect(await mailReady(db)).toEqual({ sent: 1, failed: 0 });
  expect(news()[0].text).toContain('/firmen?m=2026-11');
  expect(await mailReady(db)).toEqual({ sent: 0, failed: 0 });
  await db.query(`delete from zt_rate_limits`);
  at('2027-01-12T06:00:00Z');
  await ago(12);
  expect(await mailReady(db)).toEqual({ sent: 0, failed: 0 });
});

it('a pay item alone is no month that is ready', async () => {
  await approve(a);
  await approve(b);
  await db.query(`update zt_periods set status = 'exported' where org_id = $1`, [a.org]);
  await db.query(`insert into zt_pay_items (org_id, user_id, year, month, label, qty, unit, created_by) values ($1, $2, 2026, 11, 'Prämie', 50, 'eur', $3)`, [a.org, a.people[0], a.owner]);
  expect(await mailReady(db)).toEqual({ sent: 1, failed: 0 });
  expect(news()[0].text).toMatch(/freigegeben bei:\nBäckerei Ölz: 2 Personen\n\nDie übrigen Firmen:\nAlpha Bau: schon übernommen, neu sind Nachträge/);
});

it('nothing on days off, for what is handed over already, when it is switched off, or to an address nobody has used', async () => {
  await approve(a);
  await approve(b);
  for (const day of ['2026-12-12', '2026-12-08']) {
    at(`${day}T06:00:00Z`); // a Saturday and a holiday
    expect(await mailReady(db)).toEqual({ sent: 0, failed: 0 });
  }
  at('2026-12-10T06:00:00Z');
  await db.query(`update zt_orgs set settings = settings || '{"payrollReady":false}' where id = $1`, [a.org]);
  await db.query(`update zt_periods set status = 'exported' where org_id = $1`, [b.org]);
  expect(await mailReady(db)).toEqual({ sent: 0, failed: 0 });
  await db.query(`update zt_orgs set settings = settings || '{"payrollReady":true}' where id = $1`, [a.org]);
  await db.query(`update zt_users set last_login_at = null where id = $1`, [a.office]);
  expect(await mailReady(db)).toEqual({ sent: 0, failed: 0 });
  expect(news()).toEqual([]);
});
