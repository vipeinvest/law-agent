import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());

import * as all from '@/app/api/export/all/route';
import * as onePerson from '@/app/api/export/person/route';
import * as me from '@/app/api/me/export/route';
import { exportBusy, EXPORTED, NOT_EXPORTED } from '@/lib/full-export';

/** The ZIP with everything, for the owner, and the one about a single person. */
let b: Bench;
let boss: string, admin: string, eva: string, tom: string, other: string;

beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  admin = await b.addUser('admin', 'Adam Admin');
  eva = await b.addUser('employee', 'Eva Müller', { hourlyCost: 28.5 });
  tom = await b.addUser('employee', 'Tom Taler');
  await b.entry(eva, '2026-10-05', '08:00', '16:30', 30);
  await b.entry(tom, '2026-10-05', '09:00', '17:00', 0);
  const q = (sql: string, params: unknown[] = []) => b.db.query(sql, params);
  await q(`update zt_time_entries set note = '=1+1; "Zitat"' where user_id = $1`, [eva]);
  await q(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-10-06','2026-10-07','sick','approved')`, [b.orgId, tom]);
  for (const [who, n] of [[eva, 1], [eva, 2], [tom, 3]] as const) await q(`insert into zt_documents (org_id, user_id, kind, title, month, size_bytes, content, fingerprint) values ($1,$2,'payslip','Lohnzettel Oktober 2026','2026-10-01',4,$3,$4)`, [b.orgId, who, Buffer.from(`PDF${n}`), String(n)]);
  await q(`insert into zt_files (org_id, user_id, kind, filename, mime, size_bytes, sha256, content) values ($1,$2,'id_card','Mein Paß.jpg','image/jpeg',3,'x',$3)`, [b.orgId, eva, Buffer.from('JPG')]);
  await q(`insert into zt_employee_profiles (org_id, user_id, data, submitted_at) values ($1,$2,$3,now())`, [b.orgId, eva, JSON.stringify({ person: { firstName: 'Eva', lastName: 'Müller', svNumber: '1234010180' }, bank: { iban: 'AT611904300234573201' } })]);
  await q(`insert into zt_pins (user_id, org_id, pin_hash) values ($1,$2,'geheime-pin')`, [eva, b.orgId]);
  await q(`insert into zt_api_keys (org_id, name, key_prefix, key_hash) values ($1,'Kanzlei','zt_abc','geheimer-schluessel')`, [b.orgId]);
  const shift = async (who: string, date: string, status: string) => (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, status) values ($1,$2,$3,'08:00','12:00',$4) returning id`, [b.orgId, who, date, status])).rows[0].id;
  await shift(eva, '2026-12-01', 'published');
  await shift(eva, '2026-12-02', 'draft');
  const sick = await shift(tom, '2026-12-03', 'published');
  await q(`insert into zt_shift_offers (org_id, shift_id, user_id, offered) values ($1,$2,$3,$4)`, [b.orgId, sick, eva, JSON.stringify({ userId: tom, date: '2026-12-03', start: '08:00', end: '12:00' })]);
  // another company
  other = (await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('fremd', 'Fremd GmbH') returning id`)).rows[0].id;
  const stranger = (await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name) values ($1,'fremd@example.at','Fremde Person') returning id`, [other])).rows[0].id;
  await q(`insert into zt_time_entries (org_id, user_id, date, duration_minutes) values ($1,$2,'2026-10-05',60)`, [other, stranger]);
  await q(`insert into zt_audit_log (org_id, actor_email, action, entity) values ($1,'fremd@example.at','login','user')`, [other]);
});
afterAll(() => b.close());

/** Reads a ZIP by its directory, as the programs do that open it. */
function unzip(zip: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  for (let i = 0, at = zip.readUInt32LE(end + 16); i < zip.readUInt16LE(end + 10); i++) {
    const [packed, size, name, extra, from] = [zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt32LE(at + 42)];
    const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28);
    const content = inflateRawSync(zip.subarray(start, start + packed));
    expect(content.length).toBe(size);
    out[zip.toString('utf8', at + 46, at + 46 + name)] = content;
    at += 46 + name + extra;
  }
  return out;
}
const download = async (route: { GET: typeof all.GET }, url: string) => {
  const r = await b.call(route.GET, { url });
  expect(r.status).toBe(200);
  const files = unzip(Buffer.from(await r.res.arrayBuffer()));
  return { files, text: (name: string) => files[name].toString('utf8'), json: (name: string) => JSON.parse(files[`Daten/${name}.json`].toString('utf8')) };
};

it('knows every table, so a new one cannot be forgotten', async () => {
  const { rows } = await b.db.query<{ t: string }>(`select table_name as t from information_schema.tables where table_schema = 'public' and table_name like 'zt\\_%'`);
  expect(rows.map((r) => r.t).filter((t) => t !== 'zt_migrations').sort()).toEqual([...EXPORTED, ...NOT_EXPORTED].sort());
});

it('gives the owner everything, and only the own company', async () => {
  await b.as(boss);
  expect((await b.call(all.GET, { url: '/?info=1' })).body).toEqual({ people: 4, documents: 4, bytes: 15, busy: false });
  const zip = await download(all, '/');
  expect(zip.text('Tabellen/Buchungen.csv').split('\r\n')).toEqual([
    '\uFEFFPerson;Personalnummer;Datum;Beginn;Ende;Pause min;Pause von–bis;Dauer min;Art;Ort;Projekt;Notiz;Quelle',
    `Eva Müller;P-3;5.10.2026;08:00;16:30;30;;;Arbeit;Büro;;"'=1+1; ""Zitat""";eingetragen`,
    'Tom Taler;P-4;5.10.2026;09:00;17:00;0;;;Arbeit;Büro;;;eingetragen',
  ]);
  expect(zip.text('Tabellen/Dienstplan.csv')).toContain('2.12.2026;08:00;12:00;0;Büro;;;Entwurf');
  // two payslips with the same title are both there
  expect(Object.keys(zip.files).filter((n) => n.startsWith('Personen/')).sort()).toEqual(['Personen/Eva_Muller_P-3/Lohnzettel_Oktober_2026.pdf', 'Personen/Eva_Muller_P-3/Lohnzettel_Oktober_2026_2.pdf', 'Personen/Eva_Muller_P-3/Personalstammblatt.pdf', 'Personen/Eva_Muller_P-3/Unterlagen/Lichtbildausweis_Mein_Pass.jpg', 'Personen/Tom_Taler_P-4/Lohnzettel_Oktober_2026.pdf']);
  expect(zip.text('Personen/Tom_Taler_P-4/Lohnzettel_Oktober_2026.pdf')).toBe('PDF3');
  expect(zip.json('users')).toHaveLength(4);
  expect(zip.json('users').find((u: { id: string }) => u.id === eva).employment.hourlyCost).toBe(28.5);
  expect(zip.json('time_entries')).toHaveLength(2);
  expect(zip.json('shift_offers')).toHaveLength(1);
  expect(zip.json('audit_log')).toEqual([expect.objectContaining({ action: 'export.all', actor_id: boss })]);
  for (const t of EXPORTED) expect(Object.keys(zip.files), t).toContain(`Daten/${t.slice(3)}.json`);
  const everything = Object.values(zip.files).map((f) => f.toString('utf8')).join('\n');
  for (const secret of ['geheime-pin', 'geheimer-schluessel', 'token_hash', 'Fremde Person', 'fremd@example.at', other]) expect(everything).not.toContain(secret);
  expect(exportBusy(b.orgId)).toBe(false);
});

it('has the receipts of expenses with their list', async () => {
  await b.db.query(`insert into zt_expenses (org_id, user_id, date, kind, purpose, amount, mime, size_bytes, sha256, content) values ($1,$2,'2026-10-05','material','Schrauben',24.9,'image/png',4,'s','\\x01020304'), ($1,$2,'2026-10-05','material','Schrauben',3,'application/pdf',1,'t','\\x05')`, [b.orgId, eva]);
  await b.as(boss);
  const zip = await download(all, '/');
  expect(Object.keys(zip.files).filter((n) => n.includes('/Belege/')).sort()).toEqual(['Personen/Eva_Muller_P-3/Belege/2026-10-05_Schrauben.pdf', 'Personen/Eva_Muller_P-3/Belege/2026-10-05_Schrauben.png']);
  expect([...zip.files['Personen/Eva_Muller_P-3/Belege/2026-10-05_Schrauben.png']]).toEqual([1, 2, 3, 4]);
  expect(zip.text('Tabellen/Auslagen.csv')).toContain('Eva Müller;P-3;5.10.2026;Material und Werkzeug;Schrauben;24,9;ja;offen');
  expect(zip.json('expenses')[0]).not.toHaveProperty('content');
  await b.db.query(`delete from zt_expenses`);
});

it('has the questions of payroll, also those about nobody', async () => {
  for (const id of [eva, null]) await b.db.query(`insert into zt_payroll_questions (org_id, user_id, year, month, question) values ($1,$2,2026,10,$3)`, [b.orgId, id, id ? 'Zu Eva' : 'Zum Monat']);
  await b.as(boss);
  const zip = await download(all, '/');
  const asked = ['payroll_questions', 'payroll_questions_allgemein'].map((t) => zip.json(t).map((q: { question: string }) => q.question));
  expect(asked).toEqual([['Zu Eva'], ['Zum Monat']]);
});

it('is for owners only', async () => {
  for (const who of [admin, eva]) {
    await b.as(who);
    for (const url of ['/', '/?info=1']) expect((await b.call(all.GET, { url })).status).toBe(401);
  }
});

it('runs once at a time, and a download that was broken off does not block the next', async () => {
  await b.as(boss);
  const first = await all.GET(new Request('http://localhost/'), { params: {} });
  const reader = first.body!.getReader();
  await reader.read();
  expect((await b.call(all.GET, { url: '/' })).status).toBe(429);
  expect((await b.call(all.GET, { url: '/?info=1' })).body.busy).toBe(true);
  await reader.cancel();
  await download(all, '/');
});

it('fails instead of handing out half a file', async () => {
  await b.as(boss);
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const query = b.db.query.bind(b.db);
  vi.spyOn(b.db, 'query').mockImplementation((async (text: string, params?: unknown[]) => {
    if (text.includes('from zt_projects where') && text.includes('row_to_json')) throw new Error('gone');
    return query(text, params);
  }) as typeof b.db.query);
  const r = await all.GET(new Request('http://localhost/'), { params: {} });
  await expect(r.arrayBuffer()).rejects.toThrow('gone');
  vi.mocked(b.db.query).mockRestore();
  log.mockRestore();
  expect(exportBusy(b.orgId)).toBe(false);
});

it('gives one person what is about that person, by an admin or by themselves', async () => {
  await b.as(admin);
  const url = `/?userId=${eva}`;
  const byAdmin = await download(onePerson, url);
  await b.as(eva);
  const own = await download({ GET: me.GET }, '/?format=zip');
  for (const zip of [byAdmin, own]) {
    expect(zip.json('users').map((u: { id: string }) => u.id)).toEqual([eva]);
    expect(zip.json('users')[0].employment.hourlyCost).toBe(28.5); // the privacy page says it is in there
    expect(zip.json('time_entries')).toHaveLength(1);
    expect(zip.json('employee_profiles')[0].data.bank.iban).toBe('AT611904300234573201');
    // plans nobody told the person about are not in it, nor who dropped out
    expect(zip.json('shifts').map((x: { date: string }) => x.date)).toEqual(['2026-12-01']);
    expect(zip.text('Tabellen/Dienstplan.csv')).not.toContain('2.12.2026');
    expect(zip.text('Tabellen/Anfragen einzuspringen.csv')).toContain('3.12.2026 08:00–12:00;offen');
    expect(Object.keys(zip.files)).toContain('Dokumente/Lohnzettel_Oktober_2026.pdf');
    const everything = Object.values(zip.files).map((f) => f.toString('utf8')).join('\n');
    for (const x of [tom, 'Tom Taler', 'Kanzlei', 'geheime-pin']) expect(everything).not.toContain(x);
  }
  expect((await b.call(onePerson.GET, { url })).status).toBe(401); // no employee gets it about others
  expect((await b.db.query(`select action, entity_id from zt_audit_log where action in ('export.person','me.export')`)).rows).toEqual([{ action: 'export.person', entity_id: eva }, { action: 'me.export', entity_id: eva }]);
});

it('works for people who have left, not for those of another company', async () => {
  await b.db.query(`update zt_users set active = false, email = null where id = $1`, [tom]);
  await b.as(admin);
  expect((await download(onePerson, `/?userId=${tom}`)).text('LIESMICH.txt')).toContain('Datenauskunft für Tom Taler, Probe GmbH');
  const stranger = (await b.db.query<{ id: string }>(`select id from zt_users where org_id = $1`, [other])).rows[0].id;
  expect((await b.call(onePerson.GET, { url: `/?userId=${stranger}` })).status).toBe(404);
  expect((await b.call(onePerson.GET, { url: '/?userId=x' })).status).toBe(400);
});

it('has the questionnaire in the own data as JSON as well', async () => {
  await b.as(eva);
  const { body } = await b.call(me.GET, { url: '/?format=json' });
  expect(body.questionnaire.data.person.svNumber).toBe('1234010180');
  expect(body.uploads).toEqual([expect.objectContaining({ filename: 'Mein Paß.jpg', url: expect.stringContaining('/api/files/') })]);
});
