import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addOrg, addUser, call, mails, openTestDb, signIn } from '../support/app';
import { DEFAULT_FORMAT, TEMPLATES } from '@/domain/payroll-file';
import { PATCH as settings } from '@/app/api/admin/org/route';
import { PUT } from '@/app/api/export/format/route';
import { GET as payroll } from '@/app/api/export/payroll/route';
import { POST as send } from '@/app/api/export/send/route';
import { payrollCodes } from '@/lib/export/wages';
import { payrollFiles, programFile } from '@/lib/export/payroll-files';
import type { Session } from '@/lib/auth';
import type { Db } from '@/db/client';

/** The file for the payroll program: set up by those who run the company or do its payroll, for several companies at once. */
vi.setConfig({ testTimeout: 30_000 });
const OFFICE = 'lohn@kanzlei.at';
const EMP = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', startDate: '2026-11-01' };
let db: Db;
let [a, b, other] = ['', '', ''];
const id: Record<string, string> = {};
const org = async (o: string) => (await db.query<any>(`select * from zt_orgs where id = $1`, [o])).rows[0];
const put = (json: object) => call(PUT, { method: 'PUT', json });
const file = async () => {
  const r = await call(payroll, { method: 'GET', url: 'http://t/api/export/payroll?year=2026&month=11&format=program' });
  return { status: r.status, name: r.res.headers.get('content-disposition'), text: r.status === 200 ? new TextDecoder('windows-1252').decode(await r.res.arrayBuffer()) : '' };
};

beforeAll(async () => {
  db = await openTestDb();
  [a, b, other] = [await addOrg(db, 'maler'), await addOrg(db, 'baecker'), await addOrg(db, 'fremd')];
  for (const [name, o] of [['a', a], ['b', b]] as const) {
    id[`owner_${name}`] = await addUser(db, o, `chef@${name}.at`, { role: 'owner', employment: { ...EMP, recordsTime: false } });
    id[`office_${name}`] = await addUser(db, o, OFFICE, { role: 'payroll' });
    id[`person_${name}`] = await addUser(db, o, `p@${name}.at`, { name: 'Jürgen Kovač', employment: EMP });
    await db.query(`update zt_users set personnel_no = '17' where id = $1`, [id[`person_${name}`]]);
    await db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source) values ($1,$2,'2026-11-03','2026-11-03T07:00:00Z','2026-11-03T15:30:00Z',30,'work','office','manual')`, [o, id[`person_${name}`]]);
  }
  id.manager = await addUser(db, a, 'leitung@a.at', { role: 'manager' });
  id.stranger = await addUser(db, other, 'chef@fremd.at', { role: 'owner' });
  await db.query(`update zt_users set last_login_at = now()`);
});
afterAll(() => db.close());

describe('the import file', () => {
  it('is set up by the payroll office for several clients, each with its number, and is there in every export', async () => {
    await signIn(db, id.office_a);
    expect((await file()).status).toBe(404);
    const format = { ...DEFAULT_FORMAT, columns: TEMPLATES['Mit Klientennummer'] };
    const r = await put({ format, codes: { normal: '100', vacation: '2000' }, firms: [{ account: id.office_a, client: '4711' }, { account: id.office_b, client: '4712' }] });
    expect([r.status, r.body]).toEqual([200, { saved: 2 }]);
    const f = await file();
    expect(f.name).toContain('Importdatei_');
    expect(f.text.split('\r\n')).toEqual(expect.arrayContaining(['Klientennummer;Personalnummer;Lohnart;Menge;Monat;Jahr', '4711;17;100;8,00;11;2026']));
    expect(f.text).not.toContain('9000'); // the balance is nothing to be paid
    expect(payrollCodes(await org(b)).normal.code).toBe('100');
    const zip = await payrollFiles(db, { user: (await db.query<any>(`select * from zt_users where id = $1`, [id.office_b])).rows[0], org: await org(b), sessionId: 't' } as Session, 2026, 11);
    const own = zip.files.find((x) => x.name.startsWith('Importdatei_'))!;
    expect(new TextDecoder('windows-1252').decode(own.content)).toContain('4712;17;100;8,00;11;2026');
    const { rows } = await db.query<any>(`select org_id, actor_id, after from zt_audit_log where action = 'org.payroll_file' order by id`);
    expect(rows.map((x) => [x.org_id, x.actor_id, x.after.payrollFile.client]).sort()).toEqual([[a, id.office_a, '4711'], [b, id.office_b, '4712']].sort());
  });

  it('keeps every number when two wage types share one, and only takes over what was changed', async () => {
    await signIn(db, id.office_a);
    const firms = [{ account: id.office_a, client: '4711' }, { account: id.office_b, client: '4712' }];
    const format = { ...DEFAULT_FORMAT, columns: TEMPLATES['Mit Klientennummer'] };
    expect((await put({ format, codes: { travel: '100' }, firms: firms.slice(0, 1) })).status).toBe(200);
    expect([payrollCodes(await org(a)).normal.code, payrollCodes(await org(a)).travel.code]).toEqual(['100', '100']);
    // the owner changes a number while the office has the page open: it stays
    await signIn(db, id.owner_a);
    expect((await call(settings, { method: 'PATCH', json: { payrollCodes: { sick: { code: '2101', label: 'Krank' } } } })).status).toBe(200);
    expect(payrollCodes(await org(a)).travel.code).toBe('100');
    await signIn(db, id.office_a);
    expect((await put({ format, codes: { night: '77' }, firms })).status).toBe(200);
    for (const o of [await org(a), await org(b)]) expect(Object.fromEntries(['normal', 'travel', 'sick', 'night', 'vacation'].map((k) => [k, payrollCodes(o)[k].code]))).toEqual({ normal: '100', travel: '100', sick: '2101', night: '77', vacation: '2000' });
  });

  it('leaves out travel that is part of the hours, and keeps it where it is paid on its own', async () => {
    const travel = (o: any, included: boolean) => new TextDecoder().decode(programFile(o, { year: 2026, month: 11, items: [], employees: [{ user: { id: 'x', name: 'Eva', personnel_no: '5' }, employment: {}, rules: { travelCountsAsWork: included }, summary: { from: '2026-11-01', to: '2026-11-30', workedMinutes: 480, travelMinutes: 120, overtimeMinutes: 0, mehrarbeitMinutes: 0, overtime50Minutes: 0, overtime100Minutes: 0, allInOvertime: { ot50: 0, ot100: 0, extra: 0 }, absenceDays: {} } }] } as any)!.content);
    const o = await org(b);
    expect(travel(o, true)).not.toContain(';2,00;');
    expect(travel(o, true)).toContain('4712;5;100;8,00;11;2026');
    expect(travel(o, false)).toContain('4712;5;100;2,00;11;2026');
  });

  it('goes with the mail to payroll', async () => {
    await signIn(db, id.owner_a);
    expect((await call(send, { json: { year: 2026, month: 11, to: OFFICE, markExported: false } })).body.attachments).toEqual(expect.arrayContaining([expect.stringMatching(/^Importdatei_.*\.csv$/)]));
    expect(mails.at(-1)!.to).toBe(OFFICE);
  });

  it('is nothing for managers and employees, and never for a company that is not one\'s own', async () => {
    const own = (account: string) => ({ format: DEFAULT_FORMAT, codes: {}, firms: [{ account, client: '' }] });
    for (const u of [id.manager, id.person_a]) {
      await signIn(db, u);
      expect((await put(own(u))).status).toBe(403);
    }
    await signIn(db, id.owner_a);
    for (const account of [id.stranger, id.owner_b, id.office_a]) expect((await put(own(account))).status).toBe(404);
    await signIn(db, id.office_a);
    // one company out of reach: nothing is saved for the others either
    const before = (await org(a)).settings;
    expect((await put({ ...own(id.office_a), firms: [{ account: id.office_a, client: '1' }, { account: id.stranger, client: '2' }] })).status).toBe(404);
    expect((await org(a)).settings).toEqual(before);
    expect((await org(other)).settings.payrollFile).toBeUndefined();
    expect((await put({ ...own(id.office_a), firms: [{ account: id.office_a, client: '1' }, { account: id.office_a, client: '2' }] })).status).toBe(400);
  });

  it('can be dropped again for one company; the numbers of the wage types stay', async () => {
    await signIn(db, id.office_a);
    expect((await put({ format: null, firms: [{ account: id.office_a, client: '' }] })).status).toBe(200);
    expect((await file()).status).toBe(404);
    expect((await org(a)).settings.payrollFile).toBeUndefined();
    expect((await org(a)).settings.payrollCodes.normal.code).toBe('100');
    expect((await org(b)).settings.payrollFile.client).toBe('4712');
  });

  it('refuses a file nobody could import', async () => {
    await signIn(db, id.owner_a);
    const r = await put({ format: { ...DEFAULT_FORMAT, columns: [{ key: 'pn' }, { key: 'code' }, { key: 'units' }] }, codes: {}, firms: [{ account: id.owner_a, client: '' }] });
    expect(r.status).toBe(400);
  });
});
