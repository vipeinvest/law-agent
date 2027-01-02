import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addOrg, addUser, call, count, openTestDb, signIn } from '../support/app';
import type { Db } from '@/db/client';
import { GET as preview, POST as run } from '@/app/api/admin/retention/route';
import { POST as hold } from '@/app/api/admin/retention/hold/route';
import { GET as getFile } from '@/app/api/files/[id]/route';
import { GET as apiV1 } from '@/app/api/v1/[...path]/route';
import { createApiKey } from '@/lib/apikeys';
import { retentionDue, runHousekeeping } from '@/lib/maintenance';

let db: Db;
let n = 0;
let org: string;
let owner: string;
const YEAR = new Date().getUTCFullYear();
const OLD = YEAR - 10; // before the cut-off
const KEPT = YEAR - 5; // inside the 7 years
const PERSONAL_TABLES = ['zt_files', 'zt_documents', 'zt_employee_profiles', 'zt_onboarding', 'zt_timers', 'zt_sessions', 'zt_availability', 'zt_oncall', 'zt_casual_days', 'zt_trips', 'zt_journeys', 'zt_expenses', 'zt_user_qualifications', 'zt_youth_records', 'zt_sick_claims', 'zt_pay_terms', 'zt_contract_dates'];

beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  org = await addOrg(db, `firma${++n}`);
  owner = await addUser(db, org, `chef${n}@firma.at`, { role: 'owner', name: 'Chefin' });
  await signIn(db, owner);
});

/** A person with every kind of personal data the app stores. */
async function person(email: string, name: string, opts: { active?: boolean; endDate?: string } = {}): Promise<{ id: string; file: string }> {
  const id = await addUser(db, org, email, { name, active: opts.active ?? false, personnelNo: 'P-777', employment: { endDate: opts.endDate, weeklyMinutes: 2400 } });
  const file = (await db.query<{ id: string }>(`insert into zt_files (org_id, user_id, kind, filename, mime, size_bytes, sha256, content) values ($1,$2,'id_card','pass_${name}.jpg','image/jpeg',3,'x','\\x010203') returning id`, [org, id])).rows[0].id;
  await db.query(`insert into zt_documents (org_id, user_id, kind, title, month, size_bytes, content, fingerprint) values ($1,$2,'payslip','Lohnzettel',$3,3,'\\x010203','x')`, [org, id, `${KEPT}-03-01`]);
  await db.query(`insert into zt_employee_profiles (user_id, org_id, data) values ($1,$2,$3)`, [id, org, JSON.stringify({ person: { lastName: name, svNumber: '1000010190' }, bank: { iban: 'AT611904300234573201' } })]);
  await db.query(`insert into zt_onboarding (org_id, user_id, token_hash, status, expires_at) values ($1,$2,$3,'reviewed', now())`, [org, id, `hash-${id}`]);
  await db.query(`insert into zt_timers (user_id, org_id, started_at, note) values ($1,$2, now(), 'privat')`, [id, org]);
  await db.query(`insert into zt_sessions (user_id, token_hash, expires_at, ip) values ($1,$2, now() + interval '1 day', '81.10.1.1')`, [id, `s-${id}`]);
  await db.query(`insert into zt_mail_log (org_id, to_email, template, subject, status) values ($1,$2,'invite','Einladung','sent')`, [org, email]);
  await db.query(`insert into zt_availability (org_id, user_id, kind, weekday) values ($1,$2,'no',1)`, [org, id]);
  await db.query(`insert into zt_oncall (org_id, user_id, date, start_time, end_time) values ($1,$2,$3,'17:00','08:00')`, [org, id, `${KEPT}-03-02`]);
  await db.query(`insert into zt_casual_days (org_id, user_id, date) values ($1,$2,$3)`, [org, id, `${KEPT}-03-02`]);
  await db.query(`insert into zt_trips (org_id, user_id, date, origin, destination, purpose, vehicle, km) values ($1,$2,$3,'Wien','Linz','Kunde','car',184)`, [org, id, `${KEPT}-03-02`]);
  await db.query(`insert into zt_journeys (org_id, user_id, from_date, from_time, to_date, to_time, destination, purpose) values ($1,$2,$3,'08:00',$3,'18:00','Linz','Kunde')`, [org, id, `${KEPT}-03-02`]);
  await db.query(`insert into zt_expenses (org_id, user_id, date, kind, purpose, amount) values ($1,$2,$3,'other','Schrauben',5)`, [org, id, `${KEPT}-03-02`]);
  await db.query(`with q as (insert into zt_qualifications (org_id, name) values ($1, gen_random_uuid()::text) returning id) insert into zt_user_qualifications (org_id, user_id, qualification_id) select $1, $2, id from q`, [org, id]);
  await db.query(`insert into zt_youth_records (org_id, user_id, residence) values ($1,$2,'Wien')`, [org, id]);
  await db.query(`insert into zt_sick_claims (org_id, user_id, date_from, date_to, status) values ($1,$2,$3,$3,'claimed')`, [org, id, `${YEAR - 1}-02-01`]);
  await db.query(`insert into zt_pay_terms (org_id, user_id, valid_from, pay, base, divider) values ($1,$2,$3,3800,3100,143)`, [org, id, `${OLD}-02-01`]);
  await db.query(`insert into zt_contract_dates (org_id, user_id, kind, label, due, remind_on) values ($1,$2,'other','Dienstwagen',$3,$3)`, [org, id, `${YEAR}-02-01`]); // goes with the person, not with its year
  for (const y of [OLD, KEPT]) {
    await db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, note) values ($1,$2,$3,480,'Arzttermin')`, [org, id, `${y}-03-02`]);
    await db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, note) values ($1,$2,$3,$3,'vacation','Hochzeit')`, [org, id, `${y}-03-03`]);
    await db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, note) values ($1,$2,$3,'08:00','16:00','Notiz')`, [org, id, `${y}-03-02`]);
    await db.query(`insert into zt_periods (org_id, user_id, year, month, status, balance_end, employee_note, submitted_ip, summary) values ($1,$2,$3,3,'approved',42,'meine Notiz','81.10.1.1','{"workedMinutes":480}')`, [org, id, y]);
  }
  await db.query(`insert into zt_audit_log (org_id, actor_id, actor_email, action, entity, entity_id, before, after, ip) values
    ($1,$2,'chef','user.update','user',$3::text, $4, $4, '10.0.0.1'),
    ($1,$3::uuid,$5,'entry.create','time_entry','e1', null, $6, '81.10.1.1')`, [org, owner, id, JSON.stringify({ name, email, personnel_no: 'P-777' }), email, JSON.stringify({ user_id: id, date: `${KEPT}-03-02`, note: 'Arzttermin' })]);
  // later: another e-mail address, wrong codes for the earlier one, a reason written by the manager, a file name
  const period = (await db.query<{ id: string }>(`select id from zt_periods where user_id = $1 and year = $2`, [id, KEPT])).rows[0].id;
  const earlier = `frueher.${email}`;
  await db.query(`insert into zt_audit_log (org_id, actor_id, actor_email, action, entity, entity_id, before, after, ip) values
    ($1,$2,'chef','user.update','user',$3, $4, $5, '10.0.0.1'),
    ($1,null,$6,'login.failed','user',$3, null, '{"reason":"wrong_code"}', '81.10.1.1'),
    ($1,$2,'chef','period.reopen','period',$7, $8, $9, '10.0.0.1'),
    ($1,$2,'chef','export.send','period',null, null, $10, '10.0.0.1')`, [org, owner, id, JSON.stringify({ name, email: earlier }), JSON.stringify({ email }), earlier, period, JSON.stringify({ user_id: id, employee_note: 'meine Notiz' }), JSON.stringify({ reason: `${name} war im Krankenhaus` }), JSON.stringify({ month: 3, to: 'lohn@kanzlei.at', attachments: ['Lohn_03.xlsx', `Zeiten_${name.replace(' ', '_')}.pdf`] })]);
  await db.query(`insert into zt_mail_log (org_id, to_email, template, subject, status) values ($1,$2,'invite','Einladung','sent')`, [org, earlier]);
  return { id, file };
}
async function expectNothingPersonalLeft(id: string, needles: string[]) {
  for (const t of PERSONAL_TABLES) expect(await count(db, `${t} where user_id = $1`, [id]), t).toBe(0);
  const dump: unknown[] = [];
  for (const t of ['zt_users', 'zt_time_entries', 'zt_absences', 'zt_periods', 'zt_shifts', 'zt_audit_log', 'zt_mail_log']) dump.push((await db.query(`select * from ${t} where org_id = $1`, [org])).rows);
  const text = JSON.stringify(dump);
  for (const needle of [...needles, 'P-777', 'Arzttermin', 'Hochzeit', 'Notiz', '81.10.1.1', '1000010190', 'Krankenhaus']) expect(text, needle).not.toContain(needle);
}

describe('retention run', () => {
  it('removes files, profile, questionnaire and sessions of former employees; API and download find nothing', async () => {
    const p = await person('frida.fertig@firma.at', 'Frida Fertig', { endDate: `${OLD}-06-30` });
    const key = (await createApiKey(db, org, 'LV', ['read:profiles'], { id: owner, email: null })).key;
    const profile = () => call(apiV1, { method: 'GET', url: 'http://t/', params: { path: ['employees', p.id, 'profile'] as never }, auth: `Bearer ${key}` });
    const file = () => call(getFile, { method: 'GET', params: { id: p.file } });
    expect((await profile()).status).toBe(200);
    expect((await file()).status).toBe(200);
    expect((await call(preview, { method: 'GET' })).body.formerEmployees).toMatchObject([{ id: p.id, files: 2 }]);

    const r = await call(run);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ anonymized: 1, deletedFiles: 2, deletedProfiles: 1, deletedOnboardings: 1, deletedSessions: 1 });
    expect((await profile()).status).toBe(404);
    expect((await file()).status).toBe(404);
    await expectNothingPersonalLeft(p.id, ['Frida', 'frida']);
    expect((await call(preview, { method: 'GET' })).body.formerEmployees).toEqual([]);
    // what happened, when and by whom stays readable
    const { rows } = await db.query(`select action, actor_email, after from zt_audit_log where org_id = $1 and action in ('period.reopen','export.send','login.failed') order by action`, [org]);
    expect(rows).toEqual([
      { action: 'export.send', actor_email: 'chef', after: { month: 3, to: 'lohn@kanzlei.at', attachments: ['Lohn_03.xlsx', null] } },
      { action: 'login.failed', actor_email: null, after: null },
      { action: 'period.reopen', actor_email: 'chef', after: {} },
    ]);
  });

  it('keeps the records that are still inside the retention period, without personal notes', async () => {
    const p = await person('karl.kurz@firma.at', 'Karl Kurz', { endDate: `${OLD}-06-30` });
    await call(run);
    const where = `where user_id = $1`;
    expect((await db.query(`select date, duration_minutes, note from zt_time_entries ${where}`, [p.id])).rows).toEqual([{ date: `${KEPT}-03-02`, duration_minutes: 480, note: null }]);
    expect((await db.query(`select date_from, type, note from zt_absences ${where}`, [p.id])).rows).toEqual([{ date_from: `${KEPT}-03-03`, type: 'vacation', note: null }]);
    expect((await db.query(`select year, status, balance_end, summary from zt_periods ${where}`, [p.id])).rows).toEqual([{ year: KEPT, status: 'approved', balance_end: 42, summary: { workedMinutes: 480 } }]);
  });

  it('takes the phone number out with the name', async () => {
    const p = await person('tina@firma.at', 'Tina T', { endDate: `${OLD}-06-30` });
    await db.query(`update zt_users set phone = '0664 1234567' where id = $1`, [p.id]);
    await call(run);
    expect((await db.query(`select phone, personnel_no from zt_users where id = $1`, [p.id])).rows).toEqual([{ phone: null, personnel_no: null }]);
  });

  it('takes along the questions of payroll that are about the person or name them', async () => {
    const p = await person('frage@firma.at', 'Frida Fragner', { active: false, endDate: `${OLD}-06-30` });
    const other = await person('bleibt@firma.at', 'Bea Bleibt');
    const ask = (userId: string | null, question: string, answer: string | null = null) => db.query(`insert into zt_payroll_questions (org_id, user_id, year, month, question, answer) values ($1,$2,$3,5,$4,$5)`, [org, userId, KEPT, question, answer]);
    await ask(p.id, 'Wie viele Tage?');
    await ask(null, 'Stimmt die Prämie von frida fragner?');
    await ask(other.id, 'Wer hat vertreten?', 'Frida Fragner');
    await ask(other.id, 'Wie viele Kilometer?');
    expect((await call(run)).status).toBe(200);
    expect((await db.query<{ question: string }>(`select question from zt_payroll_questions`)).rows).toEqual([{ question: 'Wie viele Kilometer?' }]);
  });

  it('leaves nobody and nothing about them in the log of the qualifications', async () => {
    const p = await person('ana@firma.at', 'Ana B', { endDate: `${OLD}-06-30` });
    await db.query(`insert into zt_audit_log (org_id, action, entity, entity_id, after) values ($1,'qualification.set','qualification','q',$2)`, [org, JSON.stringify({ user_id: p.id, qualification: 'Kranschein', valid_until: null })]);
    await call(run);
    expect((await db.query(`select before, after from zt_audit_log where org_id = $1 and action = 'qualification.set'`, [org])).rows).toEqual([{ before: null, after: null }]);
  });

  it('does not touch active people or people who left recently', async () => {
    const active = await person('anna.aktiv@firma.at', 'Anna Aktiv', { active: true });
    const recent = await person('rosa.neulich@firma.at', 'Rosa Neulich', { endDate: `${YEAR - 1}-06-30` });
    // notes on old sick leaves go with the sick leaves
    await db.query(`insert into zt_sick_claims (org_id, user_id, date_from, date_to, status) values ($1,$2,$3,$3,'claimed')`, [org, active.id, `${OLD}-02-01`]);
    // a salary goes when the next one had begun by then, the last one with the all-in contract
    await db.query(`update zt_users set employment = employment || '{"allIn":true}' where id = any($1::uuid[])`, [[active.id, recent.id]]);
    await db.query(`insert into zt_pay_terms (org_id, user_id, valid_from, pay, base, divider) values ($1,$2,$3,3700,3000,143)`, [org, active.id, `${OLD}-01-01`]);
    // so does a day in the contract that was seven years ago, whoever it is about
    await db.query(`insert into zt_contract_dates (org_id, user_id, kind, due, remind_on) values ($1,$2,'fixed_term',$3,$3)`, [org, active.id, `${OLD}-02-01`]);
    expect((await call(run)).body).toMatchObject({ anonymized: 0, deletedFiles: 0 });
    expect((await db.query(`select pay from zt_pay_terms where user_id = $1`, [active.id])).rows).toEqual([{ pay: '3800.00' }]);
    for (const p of [active, recent]) {
      for (const t of PERSONAL_TABLES) expect(await count(db, `${t} where user_id = $1`, [p.id]), t).toBe(1);
      expect(await count(db, `zt_users where id = $1 and deleted_at is null and personnel_no = 'P-777'`, [p.id])).toBe(1);
      expect(await count(db, `zt_time_entries where user_id = $1 and note = 'Arzttermin'`, [p.id])).toBe(1);
    }
    expect(await count(db, `zt_audit_log where org_id = $1 and entity = 'user' and after->>'name' = 'Anna Aktiv'`, [org])).toBe(1);
  });

  it('a salary from an all-in contract that has ended goes after seven years', async () => {
    const [ended, later] = [await person('eva.ende@firma.at', 'Eva Ende', { active: true }), await person('lia.laenger@firma.at', 'Lia Länger', { active: true })];
    const until = (day: string) => JSON.stringify({ allIn: false, earlier: [{ until: day, allIn: true, weeklyMinutes: 2400 }] });
    await db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [ended.id, until(`${OLD}-06-30`)]);
    // corrected afterwards, but approved with it
    const kept = await person('kim.kept@firma.at', 'Kim Kept', { active: true });
    await db.query(`update zt_periods set snapshot = '{"version":1,"employment":{"allIn":true}}' where user_id = $1`, [kept.id]);
    await db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [later.id, until(`${KEPT}-06-30`)]);
    expect((await call(run)).status).toBe(200);
    expect([await count(db, `zt_pay_terms where user_id = $1`, [ended.id]), await count(db, `zt_pay_terms where user_id = $1`, [later.id]), await count(db, `zt_pay_terms where user_id = $1`, [kept.id])]).toEqual([0, 1, 1]);
  });

  it('leaves everything of a person with a hold alone until it is lifted', async () => {
    const held = await person('petra.prozess@firma.at', 'Petra Prozess', { endDate: `${OLD}-06-30` });
    const other = await person('otto.ohne@firma.at', 'Otto Ohne', { endDate: `${OLD}-06-30` });
    for (const p of [held, other]) {
      await db.query(`insert into zt_documents (org_id, user_id, kind, title, month, size_bytes, content, fingerprint) values ($1,$2,'payslip','Lohnzettel',$3,3,'\\x010203','y')`, [org, p.id, `${OLD}-03-01`]);
      await db.query(`insert into zt_vacation_bookings (org_id, user_id, kind, date, days, note) values ($1,$2,'start',$3,5,'Stand')`, [org, p.id, `${OLD}-01-01`]);
      await db.query(`insert into zt_payroll_reports (org_id, user_id, year, month, figures) values ($1,$2,$3,3,'{}')`, [org, p.id, OLD]);
      await db.query(`insert into zt_corrections (org_id, user_id, action, date_from, date_to, reason) values ($1,$2,'entry_create',$3,$3,'vergessen')`, [org, p.id, `${OLD}-03-02`]);
    }
    await db.query(`update zt_audit_log set at = '${OLD}-05-05' where org_id = $1`, [org]);
    const TABLES = [...PERSONAL_TABLES, 'zt_time_entries', 'zt_absences', 'zt_shifts', 'zt_periods', 'zt_vacation_bookings', 'zt_payroll_reports', 'zt_corrections'];
    const state = async (id: string) => {
      const out: Record<string, unknown> = { user: (await db.query(`select * from zt_users where id = $1`, [id])).rows };
      for (const t of TABLES) out[t] = (await db.query(`select * from ${t} where user_id = $1 order by 1, 2`, [id])).rows;
      out.log = (await db.query(`select * from zt_audit_log where org_id = $1 and at < '${YEAR - 1}-01-01' and (actor_id = $2::uuid or entity_id = $2::text or before->>'user_id' = $2::text) order by id`, [org, id])).rows;
      return out;
    };
    expect((await call(hold, { json: { userId: held.id, reason: 'GZ 12 Cga 3/26' } })).status).toBe(200);
    const before = await state(held.id);
    expect((before.log as unknown[]).length).toBeGreaterThan(3);
    expect(await retentionDue(db, org)).toBe(`${YEAR - 8}-12-31`);
    const p1 = (await call(preview, { method: 'GET' })).body;
    expect(p1).toMatchObject({ oldEntries: 1, oldAbsences: 1, oldDocuments: 1, held: [{ id: held.id, name: 'Petra Prozess', reason: 'GZ 12 Cga 3/26' }] });
    expect(p1.formerEmployees.map((f: { id: string }) => f.id)).toEqual([other.id]);

    expect((await call(run)).body).toMatchObject({ anonymized: 1, deletedEntries: 1, deletedAbsences: 1, deletedAudit: p1.oldAudit });
    expect(await state(held.id)).toEqual(before);
    for (const t of ['zt_time_entries', 'zt_absences', 'zt_shifts', 'zt_periods']) expect(await count(db, `${t} where user_id = $1`, [other.id]), t).toBe(1);
    for (const t of ['zt_documents', 'zt_vacation_bookings', 'zt_payroll_reports', 'zt_corrections', 'zt_sick_claims', 'zt_pay_terms', 'zt_contract_dates']) expect(await count(db, `${t} where user_id = $1`, [other.id]), t).toBe(0);
    expect(await retentionDue(db, org)).toBeNull();

    expect((await call(hold, { json: { userId: held.id, reason: null } })).status).toBe(200);
    expect(await retentionDue(db, org)).toBe(`${YEAR - 8}-12-31`);
    expect((await call(run)).body).toMatchObject({ anonymized: 1, deletedEntries: 1 });
    await expectNothingPersonalLeft(held.id, ['Petra', 'petra', '12 Cga']);
    expect((await db.query(`select action from zt_audit_log where org_id = $1 and action in ('user.hold','user.release') order by id`, [org])).rows).toEqual([{ action: 'user.hold' }, { action: 'user.release' }]);
  });

  it('counts trips, journeys and expenses on their own', async () => {
    const id = await addUser(db, org, `fahrer${n}@firma.at`, { name: 'Fritz' });
    expect(await retentionDue(db, org)).toBeNull();
    await db.query(`insert into zt_trips (org_id, user_id, date, origin, destination, purpose, vehicle, km) values ($1,$2,$3,'Wien','Linz','Kunde','car',184)`, [org, id, `${OLD}-03-02`]);
    expect(await retentionDue(db, org)).toBe(`${YEAR - 8}-12-31`);
    expect((await call(preview, { method: 'GET' })).body.oldTrips).toBe(1);
    await call(run);
    expect(await count(db, `zt_trips where user_id = $1`, [id])).toBe(0);
    expect(await retentionDue(db, org)).toBeNull();
    // one that ended in the new year stays with that year
    await db.query(`insert into zt_journeys (org_id, user_id, from_date, from_time, to_date, to_time, destination, purpose) values ($1,$2,$3,'08:00',$3,'18:00','Linz','Kunde'), ($1,$2,$4,'08:00',$5,'18:00','Linz','Kunde')`, [org, id, `${OLD}-03-02`, `${YEAR - 8}-12-31`, `${YEAR - 7}-01-01`]);
    expect(await retentionDue(db, org)).toBe(`${YEAR - 8}-12-31`);
    expect((await call(preview, { method: 'GET' })).body.oldTrips).toBe(1);
    await call(run);
    expect(await count(db, `zt_journeys where user_id = $1`, [id])).toBe(1);
    await db.query(`insert into zt_expenses (org_id, user_id, date, kind, purpose, amount) values ($1,$2,$3,'other','Schrauben',5), ($1,$2,$4,'other','Schrauben',5)`, [org, id, `${OLD}-03-02`, `${KEPT}-03-02`]);
    expect(await retentionDue(db, org)).toBe(`${YEAR - 8}-12-31`);
    expect((await call(preview, { method: 'GET' })).body.oldTrips).toBe(1);
    await call(run);
    expect(await count(db, `zt_expenses where user_id = $1`, [id])).toBe(1);
  });

  it('a hold needs a reason and an admin, and stays in the company', async () => {
    const p = await person('petra.prozess@firma.at', 'Petra Prozess', { endDate: `${YEAR - 1}-06-30` });
    expect(await retentionDue(db, org)).toBe(`${YEAR - 8}-12-31`);
    expect((await call(hold, { json: { userId: p.id, reason: '  ' } })).status).toBe(400);
    await signIn(db, await addUser(db, org, `leitung${n}@firma.at`, { role: 'manager', name: 'Leitung' }));
    expect((await call(hold, { json: { userId: p.id, reason: 'Klage' } })).status).toBe(401);
    const strange = await addOrg(db, `andere${n}`);
    await signIn(db, await addUser(db, strange, `chef${n}@andere.at`, { role: 'owner', name: 'Andere' }));
    expect((await call(hold, { json: { userId: p.id, reason: 'Klage' } })).status).toBe(404);
    expect(await retentionDue(db, strange)).toBeNull();
    expect(await count(db, `zt_users where retention_hold is not null and org_id = $1`, [org])).toBe(0);
  });

  it('is all or nothing', async () => {
    const p = await person('timo.trans@firma.at', 'Timo Trans', { endDate: `${OLD}-06-30` });
    await db.exec(`create function zt_test_fail() returns trigger language plpgsql as $f$ begin raise exception 'test'; end $f$; create trigger zt_test_fail before delete on zt_sessions for each row execute function zt_test_fail();`);
    try {
      expect((await call(run)).status).toBe(500);
    } finally {
      await db.exec(`drop trigger zt_test_fail on zt_sessions; drop function zt_test_fail();`);
    }
    expect(await count(db, `zt_files where user_id = $1`, [p.id])).toBe(1);
    expect(await count(db, `zt_time_entries where user_id = $1`, [p.id])).toBe(2);
  });

  it('the nightly run completes earlier runs that left documents behind', async () => {
    const p = await person('hugo.halb@firma.at', 'Hugo Halb', { endDate: `${OLD}-06-30` });
    // state after a run of an earlier version: person anonymised, documents still there
    await db.query(`update zt_users set name = 'Ehemalige:r Mitarbeiter:in', email = 'geloescht-abc${n}@anonym.invalid', personnel_no = null, employment = '{}', deleted_at = now() where id = $1`, [p.id]);
    const active = await person('ina.immer@firma.at', 'Ina Immer', { active: true });
    expect((await runHousekeeping(db)).anonymisedCleaned).toBe(1);
    for (const t of PERSONAL_TABLES) {
      expect(await count(db, `${t} where user_id = $1`, [p.id]), t).toBe(0);
      expect(await count(db, `${t} where user_id = $1`, [active.id]), t).toBe(1);
    }
    expect(await count(db, `zt_audit_log where org_id = $1 and after::text like '%Hugo%'`, [org])).toBe(0);
    expect((await runHousekeeping(db)).anonymisedCleaned).toBe(0);
  });

  it('the nightly run also completes earlier runs that left only log entries and notes, once', async () => {
    const p = await person('hugo.halb@firma.at', 'Hugo Halb', { endDate: `${OLD}-06-30` });
    for (const t of PERSONAL_TABLES) await db.query(`delete from ${t} where user_id = $1`, [p.id]);
    await db.query(`update zt_users set name = 'Ehemalige:r Mitarbeiter:in', email = 'geloescht-abd${n}@anonym.invalid', personnel_no = null, employment = '{}', deleted_at = now() where id = $1`, [p.id]);
    expect((await runHousekeeping(db)).anonymisedCleaned).toBe(1);
    await expectNothingPersonalLeft(p.id, ['Hugo', 'hugo']);
    expect((await runHousekeeping(db)).anonymisedCleaned).toBe(0);
  });

  it('leaves log entries about others alone, also with the same name or a reused address', async () => {
    const p = await person('info@firma.at', 'Thomas Huber', { endDate: `${OLD}-06-30` });
    await db.query(`update zt_users set email = 'huber.alt@firma.at' where id = $1`, [p.id]);
    const other = await addUser(db, org, 'info@firma.at', { name: 'Thomas Huber' });
    await db.query(`insert into zt_audit_log (org_id, actor_id, actor_email, action, entity, entity_id, before, after, ip) values
      ($1,$2::uuid,'info@firma.at','login','user',$2::text, null, '{"method":"email_code"}', '91.1.1.1'),
      ($1,$2::uuid,'info@firma.at','user.update','user',$2::text, '{"name":"Thomas Huber"}', null, '91.1.1.1')`, [org, other]);
    const about = () => db.query(`select actor_email, before, after, ip from zt_audit_log where org_id = $1 and entity_id = $2 order by id`, [org, other]).then((r) => r.rows);
    const before = await about();
    const mailsTo = () => count(db, `zt_mail_log where org_id = $1 and to_email = 'info@firma.at'`, [org]);
    expect(await mailsTo()).toBe(1);
    await call(run);
    expect(await about()).toEqual(before);
    expect(await mailsTo()).toBe(1);
    expect(await count(db, `zt_audit_log where org_id = $1 and entity_id = $2 and (before is not null or after is not null)`, [org, p.id])).toBe(0);
  });

  it('clears personal data in month snapshots when that column exists and keeps the figures', async () => {
    await db.exec(`alter table zt_periods add column if not exists snapshot jsonb`);
    const p = await person('mona.monat@firma.at', 'Mona Monat', { endDate: `${OLD}-06-30` });
    const snapshot = { version: 1, name: 'Mona Monat', personnelNo: 'P-777', employment: { weeklyMinutes: 2400 }, projects: { a: { name: 'Vertrieb' } }, days: [{ date: `${KEPT}-03-02`, workedMinutes: 480, holidayName: null, entries: [{ note: 'Arzttermin', breakMinutes: 30 }] }] };
    await db.query(`update zt_periods set snapshot = $2 where user_id = $1`, [p.id, JSON.stringify(snapshot)]);
    await call(run);
    const { rows } = await db.query<{ snapshot: unknown }>(`select snapshot from zt_periods where user_id = $1`, [p.id]);
    expect(rows).toEqual([{ snapshot: { ...snapshot, name: null, personnelNo: null, days: [{ ...snapshot.days[0], entries: [{ note: null, breakMinutes: 30 }] }] } }]);
    await expectNothingPersonalLeft(p.id, ['Mona', 'mona']);
  });
});
