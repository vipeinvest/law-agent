/** One person with accounts in several companies: overview, change without a new code, files and marks for all at once. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { addOrg, addUser, call, count, mails, openTestDb, request, signIn } from '../support/app';
import type { Db } from '@/db/client';
import type { Session } from '@/lib/auth';
import { getSession } from '@/lib/auth';
import { accountsOf, firmMonth, hasSeveralAccounts } from '@/lib/firms';
import { needsApproval, payrollMonth } from '@/lib/export/common';
import { approvePeriod, reopenPeriod, submitPeriod } from '@/lib/periods';
import { isFrozenStatus } from '@/lib/repo';
import { env } from '@/lib/env';
import { GET as exportFirms } from '@/app/api/firms/export/route';
import { POST as mark } from '@/app/api/firms/route';
import { GET as whichAccount, POST as switchTo } from '@/app/api/auth/switch/route';
import { POST as requestCode } from '@/app/api/auth/request/route';
import { POST as verifyCode } from '@/app/api/auth/verify/route';
import { POST as periods } from '@/app/api/periods/route';
import { PATCH as patchUser } from '@/app/api/admin/users/route';
import { unpackedSize } from '@/lib/zip-size';

vi.setConfig({ testTimeout: 30_000 });
const OFFICE = 'lohn@kanzlei.at';
const EMP = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, allIn: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, startDate: '2026-11-01' };
let db: Db;
interface Firm { org: string; owner: string; office: string; people: string[] }
let a: Firm, b: Firm, stranger: Firm;

async function firm(slug: string, office: string, people = 2): Promise<Firm> {
  const org = await addOrg(db, slug);
  const f: Firm = { org, owner: await addUser(db, org, `chef@${slug}.at`, { role: 'owner', employment: { ...EMP, recordsTime: false } }), office: await addUser(db, org, office, { role: 'payroll', employment: { ...EMP, recordsTime: false } }), people: [] };
  for (let i = 0; i < people; i++) f.people.push(await addUser(db, org, `p${i}@${slug}.at`, { name: `Person ${i}`, employment: EMP }));
  await db.query(`update zt_users set last_login_at = now() where org_id = $1`, [org]);
  return f;
}
const session = async (user: string): Promise<Session> => {
  const u = (await db.query<any>(`select * from zt_users where id = $1`, [user])).rows[0];
  return { user: u, org: (await db.query<any>(`select * from zt_orgs where id = $1`, [u.org_id])).rows[0], sessionId: 'test', confirmedEmail: u.email };
};
async function approve(f: Firm, people = f.people, month = 11) {
  const s = await session(f.owner);
  for (const p of people) {
    await submitPeriod(db, s, { id: f.owner, email: null }, 2026, month, 'ok', p);
    await approvePeriod(db, s, { id: f.owner, email: null }, p, 2026, month);
  }
}
const state = async (f: Firm, month = 11) => {
  const list = await accountsOf(db, await session(f.office));
  return firmMonth(db, list.find((x) => x.org.id === f.org)!, 2026, month);
};
const load = (accounts: string[], month = 11) => call(exportFirms, { method: 'GET', url: `http://t/api/firms/export?year=2026&month=${month}&accounts=${accounts.join(',')}` });
/** The approvals behind the files, as the page gets them. */
const approvalsOf = async (accounts: string[], month = 11) => JSON.parse(String((await (await load(accounts, month)).res.formData()).get('approvals'))) as Array<{ account: string; periods: Array<{ id: string; approvedAt: string }> }>;
/** Names and contents of a ZIP file, read by its directory. */
async function unzip(res: Response): Promise<Map<string, Buffer>> {
  const file = (await res.formData()).get('file') as File;
  expect(file.name).toMatch(/^Lohnverrechnung_2026-\d\d\.zip$/);
  const { inflateRawSync, crc32 } = await import('node:zlib');
  const buf = Buffer.from(await file.arrayBuffer());
  expect(unpackedSize(new Uint8Array(buf).buffer, 1e8)).toBeGreaterThan(0);
  const out = new Map<string, Buffer>();
  let at = buf.readUInt32LE(buf.length - 6);
  for (let i = buf.readUInt16LE(buf.length - 12); i > 0; i--) {
    const [crc, packed, size, nameLen, start] = [buf.readUInt32LE(at + 16), buf.readUInt32LE(at + 20), buf.readUInt32LE(at + 24), buf.readUInt16LE(at + 28), buf.readUInt32LE(at + 42)];
    const content = inflateRawSync(buf.subarray(start + 30 + nameLen, start + 30 + nameLen + packed));
    expect([content.length, crc32(content)]).toEqual([size, crc]);
    out.set(buf.subarray(at + 46, at + 46 + nameLen).toString('utf8'), content);
    at += 46 + nameLen;
  }
  return out;
}

beforeAll(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-10T09:00:00Z'), toFake: ['Date'] });
  db = await openTestDb();
});
afterAll(async () => {
  vi.useRealTimers();
  await db.close();
});
beforeEach(async () => {
  await db.exec(`delete from zt_orgs; delete from zt_audit_log`);
  request.cookies.clear();
  mails.length = 0;
  a = await firm('alpha', OFFICE);
  b = await firm('beta', OFFICE);
  stranger = await firm('gamma', 'andere@kanzlei.at');
  await db.query(`update zt_orgs set name = 'Bäckerei Ölz' where id = $1`, [b.org]);
  await signIn(db, a.office);
});

describe('changing the company', () => {
  it('opens the other account without a code, ends the old session and lasts no longer', async () => {
    const before = (await db.query<{ expires_at: string }>(`select expires_at from zt_sessions`)).rows[0].expires_at;
    const old = request.cookies.get('zt_session');
    const r = await call(switchTo, { json: { account: b.office } });
    expect([r.status, r.body]).toEqual([200, { ok: true, redirect: '/admin/export' }]);
    expect(await getSession()).toMatchObject({ user: { id: b.office }, org: { id: b.org }, confirmedEmail: OFFICE });
    expect((await db.query<{ user_id: string; expires_at: string }>(`select user_id, expires_at from zt_sessions`)).rows).toEqual([{ user_id: b.office, expires_at: before }]);
    expect((await db.query<{ org_id: string; after: { method: string } }>(`select org_id, after from zt_audit_log where action = 'login'`)).rows).toMatchObject([{ org_id: b.org, after: { method: 'switch' } }]);
    request.cookies.set('zt_session', old!);
    expect(await getSession()).toBeNull();
    // and back again
    request.cookies.clear();
    await signIn(db, b.office);
    expect((await call(switchTo, { json: { account: a.office } })).status).toBe(200);
  });
  it('knows only accounts of the confirmed mailbox that are in use', async () => {
    const refused = async (account: string) => expect((await call(switchTo, { json: { account } })).status).toBe(404);
    expect(await hasSeveralAccounts(db, (await getSession())!)).toBe(true);
    await refused(stranger.office);
    await refused(b.owner);
    await db.query(`update zt_users set active = false where id = $1`, [b.office]);
    await refused(b.office);
    await db.query(`update zt_users set active = true where id = $1`, [b.office]);
    await db.query(`update zt_orgs set deleted_at = now() where id = $1`, [b.org]);
    await refused(b.office);
    expect(await hasSeveralAccounts(db, (await getSession())!)).toBe(false);
    request.cookies.clear();
    expect((await call(switchTo, { json: { account: b.office } })).status).toBe(401);
  });
  it('does not follow an address that was entered after the login', async () => {
    await signIn(db, a.owner);
    const admin = await addUser(db, a.org, 'admin@alpha.at', { role: 'admin' });
    await signIn(db, admin);
    // the address of another person's account elsewhere
    await call(patchUser, { method: 'PATCH', json: { id: admin, email: 'andere@kanzlei.at' } });
    expect((await getSession())?.user.email).toBe('andere@kanzlei.at');
    expect(await accountsOf(db, (await getSession())!)).toHaveLength(1);
    expect((await call(switchTo, { json: { account: stranger.office } })).status).toBe(404);
    expect((await load([stranger.office])).status).toBe(404);
  });
  it('asks for a login when the session is from before the mailbox was kept', async () => {
    await db.query(`update zt_sessions set email = null`);
    expect((await call(switchTo, { json: { account: b.office } })).status).toBe(404);
  });
  it('keeps the mailbox at the login with a code', async () => {
    env.demo = false;
    env.resendApiKey = 'test-key';
    request.cookies.clear();
    await call(requestCode, { json: { email: OFFICE.toUpperCase() }, xff: '81.10.1.1' });
    const code = mails[0].text.match(/\b\d{6}\b/)![0];
    expect((await call(verifyCode, { json: { email: OFFICE, code, org: 'alpha' }, xff: '81.10.1.1' })).status).toBe(200);
    expect(await accountsOf(db, (await getSession())!)).toHaveLength(2);
  });
  it('opens one session when it is asked several times at once', async () => {
    const r = await Promise.all([0, 1, 2].map(() => call(switchTo, { json: { account: b.office } })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 401, 401]);
    expect(await count(db, 'zt_sessions')).toBe(1);
  });
  it('says which account is signed in', async () => {
    expect((await call(whichAccount, { method: 'GET' })).body).toEqual({ account: a.office, firm: 'Firma alpha' });
  });
  it('works after the trial of the present company', async () => {
    await db.query(`update zt_orgs set trial_ends_at = now() - interval '3 days' where id = $1`, [a.org]);
    expect((await call(switchTo, { json: { account: b.office } })).status).toBe(200);
  });
});

describe('how far a company is', () => {
  it('goes from open to ready to done, by the people of the payroll export', async () => {
    expect(await state(a)).toMatchObject({ state: 'open', people: 2, approved: 0, submitted: 0 });
    await approve(a, [a.people[0]]);
    await submitPeriod(db, await session(a.owner), { id: a.owner, email: null }, 2026, 11, 'ok', a.people[1]);
    expect(await state(a)).toMatchObject({ state: 'open', people: 2, approved: 1, submitted: 1 });
    await approvePeriod(db, await session(a.owner), { id: a.owner, email: null }, a.people[1], 2026, 11);
    const ready = await state(a);
    expect(ready).toMatchObject({ state: 'ready', people: 2, approved: 2 });
    expect(ready.approvals).toHaveLength(2);
    expect((await call(mark, { json: { year: 2026, month: 11, firms: [{ account: a.office, periods: ready.approvals }] } })).body).toEqual({ count: 2, skipped: 0 });
    expect(await state(a)).toMatchObject({ state: 'done', approvals: [] });
  });
  it('does not wait for people who start later or left before', async () => {
    await approve(a);
    await addUser(db, a.org, 'neu@alpha.at', { employment: { ...EMP, startDate: '2026-12-01' } });
    await addUser(db, a.org, 'weg@alpha.at', { employment: { ...EMP, startDate: '2025-01-01', endDate: '2026-10-31' } });
    expect(await state(a)).toMatchObject({ state: 'ready', people: 2 });
    expect(await state(a, 9)).toMatchObject({ people: 1, state: 'open' });
  });
  it('counts the same people and approvals as the export page', async () => {
    const late = await addUser(db, a.org, 'neu@alpha.at', { employment: { ...EMP, startDate: '2026-12-01' } });
    const boss = await addUser(db, a.org, 'boss@alpha.at', { role: 'admin', employment: { ...EMP, recordsTime: false } });
    const gone = await addUser(db, a.org, 'weg@alpha.at', { active: false, employment: { ...EMP, endDate: '2026-11-13' } });
    for (const [user, date] of [[late, '2026-11-30'], [boss, '2026-11-03']]) await db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, source) values ($1,$2,$3::date, $3::date + time '08:00', $3::date + time '12:00', 0, 'manual')`, [a.org, user, date]);
    await approve(a, [a.people[0], gone]);
    for (const month of [9, 10, 11, 12]) {
      const page = await payrollMonth(db, await session(a.office), 2026, month);
      const s = await state(a, month);
      expect([month, s.people, s.approved]).toEqual([month, page.employees.filter(needsApproval).length, page.employees.filter((e) => isFrozenStatus(e.period?.status)).length]);
    }
    expect((await state(a)).people).toBe(5);
  });
  it('waits for nobody who only has an absence, and leaves out absences after the last day of work', async () => {
    const bookkeeper = await addUser(db, a.org, 'buch@alpha.at', { role: 'payroll', employment: EMP });
    const gone = await addUser(db, a.org, 'weg@alpha.at', { employment: { ...EMP, startDate: '2025-01-01', endDate: '2026-10-30' } });
    for (const [user, from, to] of [[bookkeeper, '2026-11-09', '2026-11-13'], [gone, '2026-10-26', '2026-11-06']]) await db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'vacation','approved')`, [a.org, user, from, to]);
    await approve(a);
    expect(await state(a)).toMatchObject({ state: 'ready', people: 2, approved: 2 });
    const page = await payrollMonth(db, await session(a.office), 2026, 11);
    expect(page.employees.map((e) => e.user.id).sort()).toEqual([...a.people, bookkeeper].sort());
    expect((await load([a.office])).status).toBe(200);
  });
  it('waits for a month that was opened again, whatever the contract says today', async () => {
    await approve(a);
    await call(mark, { json: { year: 2026, month: 11, firms: await approvalsOf([a.office]) } });
    await reopenPeriod(db, await session(a.owner), { id: a.owner, email: null }, a.people[0], 2026, 11, 'Nachtrag', 'keep');
    await db.query(`update zt_users set employment = employment || '{"startDate":"2026-12-01"}' where id = $1`, [a.people[0]]);
    expect(await state(a)).toMatchObject({ state: 'open', people: 2, approved: 1 });
    expect((await load([a.office])).status).toBe(409);
  });
  it('shows a manager the own team only', async () => {
    const lead = await addUser(db, a.org, OFFICE.replace('lohn', 'lead'), { role: 'manager', employment: { ...EMP, recordsTime: false } });
    await db.query(`update zt_users set manager_id = $1 where id = $2`, [lead, a.people[0]]);
    await approve(a, [a.people[0]]);
    const [own] = await accountsOf(db, await session(lead));
    expect(await firmMonth(db, own, 2026, 11)).toMatchObject({ state: 'ready', people: 1 });
  });
  it('is ready again when a month handed over before was corrected', async () => {
    await approve(a);
    await call(mark, { json: { year: 2026, month: 11, firms: [{ account: a.office, periods: (await state(a)).approvals }] } });
    const s = await session(a.owner);
    await reopenPeriod(db, s, { id: a.owner, email: null }, a.people[0], 2026, 11, 'Nachtrag', 'keep');
    expect(await state(a)).toMatchObject({ state: 'open', waiting: 1, corrections: 0 });
    await db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-09','2026-11-10','vacation','approved')`, [a.org, a.people[0]]);
    await approve(a, [a.people[0]]);
    expect(await state(a)).toMatchObject({ state: 'ready', corrections: 1, waiting: 0 });
    // also seen from the next month
    expect(await state(a, 12)).toMatchObject({ corrections: 1 });
    const zip = await unzip((await load([a.office])).res);
    expect([...zip.keys()]).toEqual(['Firma_alpha/Lohnverrechnung_Firma_alpha_2026-11.xlsx', 'Firma_alpha/Lohnarten_Firma_alpha_2026-11.csv', 'Firma_alpha/Korrekturen_Firma_alpha_2026-11.csv']);
  });
});

describe('files of several companies', () => {
  it('puts each company into its own folder and logs it there', async () => {
    await approve(a);
    await approve(b);
    const r = await load([a.office, b.office]);
    const zip = await unzip(r.res);
    expect([...zip.keys()].sort()).toEqual(['Backerei_Olz/Lohnarten_Backerei_Olz_2026-11.csv', 'Backerei_Olz/Lohnverrechnung_Backerei_Olz_2026-11.xlsx', 'Firma_alpha/Lohnarten_Firma_alpha_2026-11.csv', 'Firma_alpha/Lohnverrechnung_Firma_alpha_2026-11.xlsx']);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(new Uint8Array(zip.get('Backerei_Olz/Lohnverrechnung_Backerei_Olz_2026-11.xlsx')!).buffer);
    expect(book.worksheets.map((w) => w.name)).toContain('Lohnverrechnung');
    expect((await db.query<{ org_id: string; actor_id: string }>(`select org_id, actor_id from zt_audit_log where action = 'export.xlsx' order by org_id`)).rows).toEqual([{ org_id: a.org, actor_id: a.office }, { org_id: b.org, actor_id: b.office }].sort((x, y) => (x.org_id < y.org_id ? -1 : 1)));
  });
  it('keeps companies of the same name apart', async () => {
    await db.query(`update zt_orgs set name = 'Gasthof Post' where id = any($1::uuid[])`, [[a.org, b.org]]);
    await approve(a);
    await approve(b);
    expect(new Set([...(await unzip((await load([a.office, b.office])).res)).keys()].map((n) => n.split('/')[0])).size).toBe(2);
  });
  it('is refused while a month is open, and for accounts that are not the own ones or see no payroll', async () => {
    await approve(a);
    const open = await load([a.office, b.office]);
    expect([open.status, open.body.error]).toEqual([409, 'Bei Bäckerei Ölz ist inzwischen ein Monat nicht mehr freigegeben. Bitte die Seite neu laden.']);
    expect((await load([a.office, stranger.office])).status).toBe(404);
    await db.query(`update zt_users set role = 'employee' where id = $1`, [b.office]);
    expect((await load([b.office])).status).toBe(404);
    expect(await count(db, `zt_audit_log where action = 'export.xlsx'`)).toBe(0);
  });
  it('makes folder names that every system can open', async () => {
    await approve(a);
    for (const [name, folder] of [['..', 'alpha'], ['Huber & Söhne Ges.m.b.H.', 'Huber_Sohne_Ges.m.b.H'], ['CON', 'Firma_CON'], ['Großhandel Weiß', 'Grosshandel_Weiss'], ['Пекарня', 'alpha']]) {
      await db.query(`update zt_orgs set name = $2 where id = $1`, [a.org, name]);
      expect([...(await unzip((await load([a.office])).res)).keys()][0]).toBe(`${folder}/Lohnverrechnung_${folder}_2026-11.xlsx`);
    }
  });
  it('treats a company as new when it moves a used account to another address', async () => {
    await approve(stranger);
    await signIn(db, stranger.owner);
    expect((await call(patchUser, { method: 'PATCH', json: { id: stranger.office, email: OFFICE } })).status).toBe(200);
    const list = await accountsOf(db, await session(a.office));
    expect(list.find((x) => x.org.id === stranger.org)).toMatchObject({ isNew: true });
    await signIn(db, a.office);
    expect((await load([stranger.office])).status).toBe(404);
  });
  it('leaves out companies that were never opened', async () => {
    await approve(b);
    await db.query(`update zt_users set last_login_at = null where id = $1`, [b.office]);
    expect((await accountsOf(db, await session(a.office))).map((x) => x.isNew)).toEqual([false, true]);
    expect((await load([b.office])).status).toBe(404);
  });
});

describe('marking as handed over', () => {
  it('marks in every company and leaves out what was approved anew', async () => {
    await approve(a);
    await approve(b);
    const firms = await approvalsOf([a.office, b.office]);
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    await reopenPeriod(db, await session(b.owner), { id: b.owner, email: null }, b.people[0], 2026, 11, 'Nachtrag', 'keep');
    await approve(b, [b.people[0]]);
    await db.query(`update zt_periods set approved_at = approved_at + interval '1 minute' where user_id = $1`, [b.people[0]]);
    expect((await call(mark, { json: { year: 2026, month: 11, firms } })).body).toEqual({ count: 3, skipped: 1 });
    expect(await count(db, `zt_periods where status = 'exported'`)).toBe(3);
    expect((await db.query<{ org_id: string; actor_id: string }>(`select org_id, actor_id from zt_audit_log where action = 'period.export'`)).rows).toHaveLength(2);
  });
  it('marks what the files hold, also what was approved after the page was loaded', async () => {
    await approve(a, a.people, 11);
    await call(mark, { json: { year: 2026, month: 11, firms: await approvalsOf([a.office]) } });
    // the page is open here; then a correction is approved
    await reopenPeriod(db, await session(a.owner), { id: a.owner, email: null }, a.people[0], 2026, 11, 'Nachtrag', 'keep');
    await db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-09','2026-11-10','vacation','approved')`, [a.org, a.people[0]]);
    await approve(a, [a.people[0]]);
    const firms = await approvalsOf([a.office]);
    expect((await call(mark, { json: { year: 2026, month: 11, firms } })).body).toEqual({ count: 1, skipped: 0 });
    expect(await state(a)).toMatchObject({ state: 'done', corrections: 0 });
    expect(await approvalsOf([a.office])).toEqual([]);
  });
  it('marks nothing when one of the companies is out of reach', async () => {
    await approve(a);
    await approve(b);
    const firms = await approvalsOf([a.office, b.office]);
    await db.query(`update zt_users set active = false where id = $1`, [b.office]);
    expect((await call(mark, { json: { year: 2026, month: 11, firms } })).status).toBe(404);
    expect(await count(db, `zt_periods where status = 'exported'`)).toBe(0);
  });
  it('after the trial an approved month can still be marked as exported, but nothing approved or opened again', async () => {
    await approve(a, [a.people[0]]);
    const known = (await state(a)).approvals;
    await db.query(`update zt_orgs set trial_ends_at = $2 where id = $1`, [a.org, new Date(Date.now() - 86_400_000).toISOString()]); // the clock of the test, not of the database
    await signIn(db, a.owner);
    for (const action of ['approve', 'reopen', 'submit']) expect((await call(periods, { json: { action, userId: a.people[action === 'approve' ? 1 : 0], year: 2026, month: 11, reason: 'Nachtrag' } })).status).toBe(402);
    await signIn(db, a.people[0]);
    expect((await call(periods, { json: { action: 'export', year: 2026, month: 11, periods: known } })).status).toBeGreaterThanOrEqual(401);
    await signIn(db, a.office);
    expect((await call(periods, { json: { action: 'export', year: 2026, month: 11, periods: known } })).body).toMatchObject({ count: 1, skipped: 0 });
  });
  it('tells on the export page what was approved since it was loaded', async () => {
    await approve(a, [a.people[0]]);
    const known = (await state(a)).approvals;
    vi.setSystemTime(Date.now() + 60_000);
    await approve(a, [a.people[1]]);
    await signIn(db, a.office);
    expect((await call(periods, { json: { action: 'export', year: 2026, month: 11, periods: known } })).body).toEqual({ count: 1, skipped: 0, added: 1 });
  });
  it('touches no month of another company', async () => {
    await approve(stranger);
    const periods = (await db.query<{ id: string; approved_at: string }>(`select id, approved_at from zt_periods where org_id = $1`, [stranger.org])).rows.map((p) => ({ id: p.id, approvedAt: p.approved_at }));
    expect((await call(mark, { json: { year: 2026, month: 11, firms: [{ account: a.office, periods }] } })).body).toEqual({ count: 0, skipped: 0 });
    expect((await call(mark, { json: { year: 2026, month: 11, firms: [{ account: stranger.office, periods }] } })).status).toBe(404);
    expect(await count(db, `zt_periods where status = 'exported'`)).toBe(0);
  });
});
