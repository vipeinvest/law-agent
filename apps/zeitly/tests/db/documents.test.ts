import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { LOCKED_PDF, PROTECTED_PDF } from '../helpers/locked-pdfs';
import { payslipPdf } from '../helpers/payslips';

vi.mock('next/headers', () => nextHeadersMock());

import * as documents from '@/app/api/documents/route';
import * as preview from '@/app/api/documents/preview/route';
import * as document from '@/app/api/documents/[id]/route';
import * as meExport from '@/app/api/me/export/route';
import { documentsFor, givenDocuments, mailDocuments, type Proposal, uploadForm } from '@/lib/documents';
import { getLastMails } from '@/lib/mail';
import { retentionPreview, runRetention } from '@/lib/maintenance';
import { openPdf } from '@/lib/pdf-worker';

let b: Bench;
let owner: string, nina: string, tobias: string, lukas: string, eva: string, gone: string, payroll: string;

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  tobias = await b.addUser('employee', 'Tobias Kern', {}, nina);
  lukas = await b.addUser('employee', 'Lukas Brandstätter', {}, nina);
  eva = await b.addUser('employee', 'Eva Ohne-Zugang');
  gone = await b.addUser('employee', 'Gerd Gegangen', { endDate: '2026-12-10' });
  payroll = await b.addUser('payroll', 'Lena Lohn');
  await b.db.query(`update zt_users set email = null where id = $1`, [eva]);
  await b.db.query(`update zt_users set active = false where id = $1`, [gone]);
  await b.db.query(`insert into zt_employee_profiles (user_id, org_id, data) values ($1,$2,'{"person":{"firstName":"Tobias","lastName":"Kern","svNumber":"1237010180"}}')`, [tobias, b.orgId]);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.db.query(`delete from zt_documents`);
  await b.db.query(`delete from zt_audit_log`);
  await b.db.query(`update zt_orgs set trial_ends_at = null where id = $1`, [b.orgId]);
});

const PAGES = [
  ['Lohnabrechnung Dezember 2026', 'Kern Tobias', 'SV-Nr. 1237 010180', 'Netto 2.101,11'],
  ['Lohnabrechnung Dezember 2026', 'Brandstätter Lukas', 'Netto 2.202,22, ausbezahlt am 31.12.2026'],
  ['Seite 2 zu Brandstätter, Kommunalsteuer'],
  ['Lohnabrechnung Dezember 2026', 'Unbekannt Udo', 'Netto 2.303,33, ausbezahlt am 31.12.2026'],
];
const DEZ = { kind: 'payslip', month: '2026-12' };
type Handler = (req: Request, ctx: { params: Record<string, string> }) => Promise<Response>;
async function send(handler: Handler, as: string, data: object, files: Array<[string, Uint8Array]>) {
  await b.as(as);
  const form = new FormData();
  form.set('data', JSON.stringify(data));
  for (const [name, bytes] of files) form.append('files', new File([bytes as BlobPart], name, { type: 'application/pdf' }));
  const res = await handler(new Request('http://localhost/', { method: 'POST', body: form }), { params: {} });
  return { status: res.status, body: await res.json() };
}
const file = async (): Promise<Array<[string, Uint8Array]>> => [['Dezember.pdf', await payslipPdf(PAGES)]];
const both = () => [{ file: 0, pages: [0], userId: tobias }, { file: 0, pages: [2, 1], userId: lukas }];
const give = async (as = owner, more: object = {}, given?: Array<[string, Uint8Array]>) => {
  const files = given ?? (await file());
  return send(documents.POST, as, { ...DEZ, mail: false, parts: both(), hashes: files.map(([, f]) => createHash('sha256').update(f).digest('hex')), ...more }, files);
};
const remove = async (ids: string[]) => b.call(documents.DELETE, { method: 'DELETE', body: { ids } });
const mine = (u: string) => documentsFor(b.db, b.orgId, u);
async function open(as: string, id: string) {
  await b.as(as);
  return b.call(document.GET, { params: { id } });
}

describe('proposal', () => {
  it('finds the person of each page and keeps nothing', async () => {
    const r = await send(preview.POST, payroll, DEZ, await file());
    const p: Proposal = r.body;
    expect(p.files[0].pages.map((g) => [g.userId, g.by, g.blank])).toEqual([[tobias, 'sv', false], [lukas, 'name', false], [null, null, true], [null, null, true]]);
    expect(p.files[0]).toMatchObject({ whole: null, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(p).toMatchObject({ has: [], otherMonths: [] });
    expect(p.recipients.filter((x) => !x.access).map((x) => x.name).sort()).toEqual(['Eva Ohne-Zugang', 'Gerd Gegangen', 'Lena Lohn']);
    expect((await b.db.query(`select 1 from zt_documents`)).rows).toEqual([]);
  });
  it('says when the files are of another month and who has one already', async () => {
    await give();
    const p = (await send(preview.POST, owner, DEZ, await file())).body as Proposal;
    expect(p.has.sort()).toEqual([tobias, lukas].sort());
    expect((await send(preview.POST, owner, { ...DEZ, month: '2026-11' }, await file())).body).toMatchObject({ otherMonths: ['2026-12'], has: [] });
  });
  it('refuses what is no PDF, and a request without a month', async () => {
    expect((await send(preview.POST, owner, DEZ, [['a.pdf', new Uint8Array([1])]])).body.error).toBe('„a.pdf“ ist kein PDF.');
    expect((await send(preview.POST, owner, { kind: 'payslip' }, await file())).status).toBe(400);
    expect((await send(preview.POST, owner, DEZ, [])).status).toBe(400);
    const tiny = new Uint8Array([1]);
    expect((await send(preview.POST, owner, DEZ, Array.from({ length: 101 }, (_, i): [string, Uint8Array] => [`${i}.pdf`, tiny]))).body.error).toBe('Höchstens 100 Dateien auf einmal.');
    expect((await send(preview.POST, owner, DEZ, [['a.pdf', new Uint8Array(21 * 1024 * 1024)]])).status).toBe(413);
    // also when the sender does not say how much is coming
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => ((sent += 1 << 20), c.enqueue(new Uint8Array(1 << 20))) });
    await expect(uploadForm(new Request('http://x/', { method: 'POST', body: endless, duplex: 'half', headers: { 'content-type': 'multipart/form-data; boundary=x' } } as RequestInit))).rejects.toMatchObject({ status: 413 });
    expect(sent).toBeLessThan(40 << 20);
  });
  it('a protected file goes to one person, and only when it speaks of nobody else', async () => {
    const [f] = (await send(preview.POST, owner, DEZ, [['alle.pdf', PROTECTED_PDF]])).body.files;
    expect(f).toMatchObject({ whole: 'protected', count: 2, pages: [{ userId: null, people: [tobias, lukas] }] });
    const [locked] = (await send(preview.POST, owner, DEZ, [['Kern_Tobias.pdf', LOCKED_PDF]])).body.files;
    expect(locked).toMatchObject({ whole: 'locked', pages: [{ userId: tobias, by: 'file' }] });
  });
});

describe('handing out', () => {
  it('everybody gets only their own pages, in order', async () => {
    expect(await give(payroll)).toMatchObject({ status: 201, body: { count: 2, already: 0 } });
    const [d] = await mine(lukas);
    expect(d).toMatchObject({ title: 'Lohnzettel Dezember 2026', openedAt: null });
    const r = await open(lukas, d.id);
    expect(r.res.headers.get('content-type')).toBe('application/pdf');
    expect(r.res.headers.get('content-disposition')).toBe('inline; filename="Lohnzettel_Dezember_2026_Lukas_Brandstatter.pdf"');
    const { pages } = await openPdf('x', new Uint8Array(await r.res.arrayBuffer()), 9);
    expect(pages!.join('|')).toMatch(/Brandstätter Lukas\n.*31\.12\.2026\|Seite 2/);
    expect((await mine(lukas))[0].openedAt).toBeTruthy();
  });
  it('the same file again gives nothing twice, a changed one is added', async () => {
    await give();
    expect((await give()).body).toEqual({ count: 0, already: 2 });
    const changed: Array<[string, Uint8Array]> = [['neu.pdf', await payslipPdf([PAGES[0].map((l) => l.replace('2.101,11', '2.150,00'))])]];
    expect((await give(owner, { parts: [{ file: 0, pages: [0], userId: tobias }] }, changed)).body).toEqual({ count: 1, already: 0 });
    expect(await mine(tobias)).toHaveLength(2);
  });
  it('given for the wrong month it can be given for the right one, and the wrong one be taken back at once', async () => {
    await give(owner, { month: '2026-11' });
    expect((await give()).body).toEqual({ count: 2, already: 0 });
    const wrong = (await givenDocuments(b.db, await b.session(owner))).groups.find((g) => g.month?.startsWith('2026-11'))!;
    expect((await remove([...wrong.documents.map((d) => d.id), '00000000-0000-4000-8000-000000000000'])).status).toBe(404);
    expect(await mine(tobias)).toHaveLength(2);
    expect((await remove(wrong.documents.map((d) => d.id))).body).toEqual({ count: 2 });
    expect((await mine(tobias)).map((d) => d.title)).toEqual(['Lohnzettel Dezember 2026']);
  });
  it('amounts in form fields count: the slip of the next month is a new one', async () => {
    const slip = async (net: string): Promise<Array<[string, Uint8Array]>> => {
      const doc = await PDFDocument.load(await payslipPdf([['Lohnzettel mit Feldern für Bruttobezug und Auszahlung']]));
      const f = doc.getForm().createTextField('netto');
      f.setText(net);
      f.addToPage(doc.getPage(0));
      return [['a.pdf', await doc.save()]];
    };
    const parts = [{ file: 0, pages: [0], userId: tobias }];
    await give(owner, { parts }, await slip('2.101,11'));
    expect((await give(owner, { parts }, await slip('2.101,11'))).body).toEqual({ count: 0, already: 1 });
    expect((await give(owner, { parts }, await slip('2.202,22'))).body).toEqual({ count: 1, already: 0 });
  });
  it('refuses files that are not those that were checked', async () => {
    const hashes = (await file()).map(([, f]) => createHash('sha256').update(f).digest('hex'));
    const swapped: Array<[string, Uint8Array]> = [['Dezember.pdf', await payslipPdf([PAGES[1], PAGES[0], PAGES[2]])]];
    expect((await give(owner, { hashes }, swapped)).status).toBe(409);
    expect((await give(owner, { hashes: undefined })).status).toBe(400);
    expect(await mine(tobias)).toEqual([]);
  });
  it('a signed file for one person stays byte for byte', async () => {
    const bytes = new Uint8Array(Buffer.concat([await payslipPdf([['Vertrag'], ['Seite 2']]), Buffer.from('\n%/ByteRange [0 1 2 3]\n')]));
    await give(owner, { kind: 'other', label: 'Dienstvertrag', month: null, parts: [{ file: 0, pages: [0, 1], userId: tobias }] }, [['v.pdf', bytes]]);
    const [d] = await mine(tobias);
    expect(d.title).toBe('Dienstvertrag');
    expect(new Uint8Array(await (await open(tobias, d.id)).res.arrayBuffer())).toEqual(bytes);
    expect((await send(preview.POST, owner, { kind: 'other', label: 'Dienstvertrag', month: null }, [['v.pdf', bytes]])).body.has).toEqual([tobias]);
  });
  it('refuses a page for two people, a page that is not there and people of another company', async () => {
    const other = (await b.db.query<{ id: string }>(`with o as (insert into zt_orgs (slug, name) values ('andere-doc', 'Andere') returning id) insert into zt_users (org_id, name) select id, 'Fremd' from o returning id`)).rows[0].id;
    for (const [parts, status] of [[[{ file: 0, pages: [0], userId: tobias }, { file: 0, pages: [0], userId: lukas }], 400], [[{ file: 0, pages: [9], userId: tobias }], 400], [[{ file: 1, pages: [0], userId: tobias }], 404], [[{ file: 0, pages: [0], userId: other }], 404], [[], 400]] as const) expect((await give(owner, { parts })).status, JSON.stringify(parts)).toBe(status);
    expect((await b.db.query(`select 1 from zt_documents`)).rows).toEqual([]);
  });
  it('one mail per person without figures, and says who got none', async () => {
    const count = getLastMails().length;
    await give(owner, { mail: true, parts: [...both(), { file: 0, pages: [3], userId: eva }] });
    await vi.waitFor(async () => expect((await b.db.query(`select 1 from zt_documents where mail = 'sent'`)).rows).toHaveLength(2));
    expect(getLastMails().length).toBe(count + 2);
    expect(getLastMails()[0]).toMatchObject({ template: 'document', subject: 'Lohnzettel Dezember 2026 – Probe GmbH' });
    expect(getLastMails()[0].text).not.toMatch(/Netto|\d,\d\d/);
    expect(getLastMails()[0].attachments).toBeUndefined();
    await b.db.query(`update zt_documents set mail = 'open', created_at = now() - interval '1 hour' where user_id = any($1::uuid[])`, [[tobias, lukas]]);
    const [g] = (await givenDocuments(b.db, await b.session(owner))).groups;
    expect(g.documents.filter((d) => d.noMail).map((d) => d.name)).toEqual(['Lukas Brandstätter', 'Tobias Kern']);
    await mailDocuments(b.db, await b.session(owner));
    expect(getLastMails().length).toBe(count + 4);
  });
  it('the overview names who has none, who has no access and who opened it', async () => {
    await give(owner, { parts: [...both(), { file: 0, pages: [3], userId: gone }] });
    await open(tobias, (await mine(tobias))[0].id);
    const [g] = (await givenDocuments(b.db, await b.session(payroll))).groups;
    expect(g.without).toEqual(['Eva Ohne-Zugang', 'Inge Chefin', 'Nina Leitung']);
    expect(g.documents.map((d) => [d.name, d.access, !!d.openedAt])).toEqual([['Gerd Gegangen', false, false], ['Lukas Brandstätter', true, false], ['Tobias Kern', true, true]]);
  });
});

describe('who may do what', () => {
  it('neither managers nor employees hand out, delete or see those of others', async () => {
    await give();
    const [d] = await mine(tobias);
    for (const who of [nina, lukas]) {
      expect((await give(who)).status).toBe(401);
      expect((await send(preview.POST, who, DEZ, await file())).status).toBe(401);
      expect((await open(who, d.id)).status).toBe(404);
      expect((await b.call(document.DELETE, { method: 'DELETE', params: { id: d.id } })).status).toBe(401);
    }
    await b.as(null);
    expect((await b.call(document.GET, { params: { id: d.id } })).status).toBe(401);
    expect((await mine(tobias))[0].openedAt).toBeNull();
    for (const id of ['x', '00000000-0000-4000-8000-000000000000']) expect((await open(owner, id)).status).toBe(404);
  });
  it('payroll hands out payslips, other documents are the matter of the company', async () => {
    const contract = { kind: 'other', label: 'Verwarnung', month: null, parts: [{ file: 0, pages: [0], userId: tobias }] };
    expect((await give(payroll, contract)).status).toBe(403);
    await give(owner, contract);
    const [d] = await mine(tobias);
    expect((await open(payroll, d.id)).status).toBe(404);
    expect((await b.call(document.DELETE, { method: 'DELETE', params: { id: d.id } })).status).toBe(404);
    expect((await givenDocuments(b.db, await b.session(payroll))).groups).toEqual([]);
    expect((await givenDocuments(b.db, await b.session(owner))).groups[0].title).toBe('Verwarnung');
  });
  it('another company finds nothing', async () => {
    await give();
    const [d] = await mine(tobias);
    const org = (await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('dritte-doc', 'Dritte') returning id`)).rows[0].id;
    const boss = await b.addUser('owner', 'Boss');
    await b.db.query(`update zt_users set org_id = $1 where id = $2`, [org, boss]);
    expect((await open(boss, d.id)).status).toBe(404);
    expect((await b.call(document.DELETE, { method: 'DELETE', params: { id: d.id } })).status).toBe(404);
  });
  it('looking at it and deleting are logged, without what it says', async () => {
    await give();
    const [d] = await mine(tobias);
    await open(tobias, d.id);
    await open(owner, d.id);
    expect((await b.call(document.DELETE, { method: 'DELETE', params: { id: d.id } })).status).toBe(200);
    expect(await mine(tobias)).toEqual([]);
    const { rows } = await b.db.query<{ action: string }>(`select action from zt_audit_log where entity_id = $1 order by id`, [d.id]);
    expect(rows.map((r) => r.action)).toEqual(['document.give', 'document.view', 'document.delete']);
  });
  it('neither managers nor employees take back several, and payroll only payslips', async () => {
    await give();
    await give(owner, { kind: 'other', label: 'Verwarnung', month: null, parts: [{ file: 0, pages: [0], userId: tobias }] });
    const ids = (await mine(tobias)).map((d) => d.id);
    for (const [who, status] of [[nina, 401], [lukas, 401], [payroll, 404], [owner, 200]] as const) {
      await b.as(who);
      expect((await remove(ids)).status, who).toBe(status);
    }
  });
  it('in the trial the number of uploads is limited, looking included', async () => {
    await b.db.query(`update zt_orgs set trial_ends_at = now() + interval '9 days' where id = $1`, [b.orgId]);
    await b.db.query(`delete from zt_rate_limits`);
    expect((await send(preview.POST, owner, DEZ, [['a.pdf', await payslipPdf([['a']])]])).status).toBe(200);
    await b.db.query(`update zt_rate_limits set count = 1000`);
    expect((await send(preview.POST, owner, DEZ, await file())).status).toBe(429);
    expect((await give()).status).toBe(429);
  });
  it('after the trial documents can be read but not handed out', async () => {
    await give();
    await b.db.query(`update zt_orgs set trial_ends_at = now() - interval '1 day' where id = $1`, [b.orgId]);
    expect((await give()).status).toBe(402);
    expect((await open(tobias, (await mine(tobias))[0].id)).status).toBe(200);
  });
});

it('the own data export lists the documents', async () => {
  await give();
  await b.as(tobias);
  const r = await b.call(meExport.GET, { url: '/?format=json' });
  expect(r.body.documents).toEqual([expect.objectContaining({ title: 'Lohnzettel Dezember 2026', url: expect.stringContaining('/api/documents/') })]);
});

it('payslips go seven years after the end of their year, other documents stay with the person', async () => {
  const old = new Date().getUTCFullYear() - 8;
  await b.db.query(`insert into zt_documents (org_id, user_id, kind, title, month, size_bytes, content, fingerprint) values ($1,$2,'payslip','alt',$3,1,'\\x01','1'), ($1,$2,'payslip','neuer',$4,1,'\\x01','2'), ($1,$2,'other','Vertrag',null,1,'\\x01','3')`, [b.orgId, tobias, `${old}-12-01`, `${old + 1}-01-01`]);
  expect((await retentionPreview(b.db, b.orgId)).oldDocuments).toBe(1);
  expect((await runRetention(b.db, b.orgId, { id: owner, email: null })).deletedFiles).toBe(1);
  expect((await mine(tobias)).map((d) => d.title).sort()).toEqual(['Vertrag', 'neuer']);
});
