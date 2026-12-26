/** Expenses: entered with a photo of the receipt, looked at by the office, given back once: with the wage or directly. */
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as items from '@/app/api/admin/pay-items/route';
import * as office from '@/app/api/admin/expenses/route';
import * as list from '@/app/api/export/expenses/route';
import * as receipt from '@/app/api/expenses/[id]/route';
import * as own from '@/app/api/expenses/route';
import { MAX_RECEIPT } from '@/domain/expenses';
import { addDays, monthRange, toISODate } from '@/domain/time';
import { listExpenses, openExpenses } from '@/lib/expenses';
import { exportSize } from '@/lib/full-export';
import * as mail from '@/lib/mail';
import { TRIP_ITEMS } from '@/domain/pay-items';
import { payItems } from '@/lib/pay-items';
import { prevMonth } from '@/lib/period';
import { unzip } from '../helpers/zip';

let b: Bench;
let boss: string, nina: string, lena: string, anna: string, bert: string;
const TODAY = toISODate(new Date(), 'Europe/Vienna');
// the month before: all of it is over
const [YEAR, MONTH] = prevMonth(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)));
const { from: FIRST } = monthRange(YEAR, MONTH);
const D = (n: number) => addDays(FIRST, n - 1);
const EXPENSE = { date: D(3), kind: 'material', purpose: 'Schrauben für Kunde Huber', amount: 24.9 };
const JPEG = (more = 'a') => Buffer.from(`\xff\xd8\xff\xe0${more}`, 'latin1');

const send = async (who: string, data: unknown, file?: Buffer | null, headers: Record<string, string> = {}) => {
  await b.as(who);
  const form = new FormData();
  form.set('data', typeof data === 'string' ? data : JSON.stringify(data));
  if (file) form.set('file', new Blob([new Uint8Array(file)], { type: 'image/jpeg' }), 'beleg.jpg');
  const res = await own.POST(new Request('http://localhost/', { method: 'POST', body: form, headers }), { params: {} });
  return { status: res.status, body: await res.json() };
};
const enter = (who: string, more: object = {}, file: Buffer | null = JPEG()) => send(who, { ...EXPENSE, ...more }, file);
const rules = async (more: object = {}) => {
  await b.as(boss);
  return b.call(office.PATCH, { method: 'PATCH', body: { on: true, code: '4100', ...more } });
};
const open = async (year = YEAR, month = MONTH) => openExpenses(b.db, await b.session(boss), year, month);
const picks = async () => (await open()).people.map((p) => ({ userId: p.userId, expenses: p.expenses.map((x) => ({ id: x.id, version: x.version })) }));
const pay = async (how = 'wage', chosen?: object[], who = boss) => {
  const body = { action: 'pay', how, year: YEAR, month: MONTH, picks: chosen ?? (await picks()) };
  await b.as(who);
  return b.call(office.POST, { body });
};
const act = async (body: object, who = boss) => {
  await b.as(who);
  return b.call(office.POST, { body });
};
const look = async (who: string, id: string) => {
  await b.as(who);
  return b.call(receipt.GET, { params: { id } });
};
const paid = async () => (await payItems(b.db, await b.session(boss), YEAR, MONTH)).map((i) => `${i.name} ${i.code} ${i.label} ${i.qty} ${i.unit}`);
const expenses = (who: string) => listExpenses(b.db, b.orgId, '1900-01-01', '9999-12-31', [who]);

beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Bernd Boss');
  nina = await b.addUser('manager', 'Nina Leitung');
  lena = await b.addUser('payroll', 'Lena Lohn');
  anna = await b.addUser('employee', 'Anna Arm', {}, nina);
  bert = await b.addUser('employee', 'Bert Bein', {}, nina);
});
afterAll(() => b.close());
beforeEach(async () => {
  for (const t of ['zt_expenses', 'zt_pay_items', 'zt_audit_log', 'zt_rate_limits']) await b.db.query(`delete from ${t}`);
  await rules();
});

describe('entering', () => {
  it('keeps expense and receipt, once for a form that is sent twice', async () => {
    const request = randomUUID();
    const first = await enter(anna, { request });
    expect(first.body.expense).toMatchObject({ ...EXPENSE, receipt: 'image/jpeg', state: 'open', refused: null });
    const { id } = first.body.expense;
    expect(first.body.expense).not.toHaveProperty('sha256');
    expect((await enter(anna, { request })).body.expense.id).toBe(id);
    expect((await enter(anna, { request, amount: 25 })).body.expense).toMatchObject({ id, amount: 25 });
    expect(await expenses(anna)).toHaveLength(1);
    await pay();
    expect((await enter(anna, { request, amount: 25 })).status).toBe(200); // nothing new in it
    expect((await enter(anna, { request, amount: 26 })).status).toBe(409);
  });

  it('only what has been and can be true', async () => {
    const bad: object[] = [{ date: addDays(TODAY, 1) }, { date: addDays(TODAY, -400) }, { date: '2026-02-30' }, { amount: 0 }, { amount: -5 }, { amount: 0.004 }, { amount: 50_001 }, { amount: '24' }, { purpose: '  ' }, { kind: 'car' }];
    for (const more of bad) expect((await enter(anna, more)).status, JSON.stringify(more)).toBe(400);
    expect((await send(anna, 'no json')).status).toBe(400);
    const old = await b.addUser('employee', 'Otto Ohne', { startDate: D(10) });
    expect((await enter(old)).status).toBe(400);
    expect(await expenses(anna)).toEqual([]);
  });

  it('a file has to be a receipt, whatever it calls itself, and not too large', async () => {
    expect((await enter(anna, {}, Buffer.from('<html><script>alert(1)</script>'))).status).toBe(400);
    expect((await enter(anna, {}, Buffer.concat([JPEG(), Buffer.alloc(MAX_RECEIPT)]))).status).toBe(413);
    expect((await send(anna, EXPENSE, JPEG(), { 'content-length': String(MAX_RECEIPT * 2) })).status).toBe(413);
    expect(await expenses(anna)).toEqual([]);
  });

  it('the receipt can come later, be replaced or be taken away', async () => {
    const { id } = (await enter(anna, {}, null)).body.expense;
    expect((await look(anna, id)).status).toBe(404);
    const versions = [(await expenses(anna))[0].version];
    expect((await enter(anna, { id })).body.expense.receipt).toBe('image/jpeg');
    versions.push((await expenses(anna))[0].version);
    expect((await enter(anna, { id, purpose: 'Nägel' }, null)).body.expense).toMatchObject({ purpose: 'Nägel', receipt: 'image/jpeg' });
    await enter(anna, { id, purpose: 'Nägel' }, JPEG('b'));
    versions.push((await expenses(anna))[0].version);
    expect(Buffer.from(await (await look(anna, id)).res.arrayBuffer())).toEqual(JPEG('b'));
    expect((await enter(anna, { id, keep: false }, null)).body.expense.receipt).toBeNull();
    expect((await look(anna, id)).status).toBe(404);
    expect(new Set(versions).size).toBe(3);
  });

  it('not where the company does without, nor for payroll; what is there can still be put right', async () => {
    const { id } = (await enter(anna)).body.expense;
    expect((await enter(lena)).status).toBe(403);
    await rules({ on: false });
    expect((await enter(anna)).status).toBe(403);
    expect((await enter(anna, { id, amount: 20 }, null)).body.expense.amount).toBe(20);
    expect((await open()).people).toHaveLength(1);
  });

  it('too many files in a day are refused, expenses without one are not', async () => {
    await b.db.query(`insert into zt_rate_limits (key, count, resets_at) values ($1, 60, now() + interval '1 hour')`, [`expense:${anna}`]);
    expect((await enter(anna)).status).toBe(429);
    expect((await enter(anna, {}, null)).status).toBe(200);
  });

  it('nobody reaches the expenses of others', async () => {
    const { id } = (await enter(anna)).body.expense;
    expect((await enter(bert, { id })).status).toBe(404);
    await b.as(bert);
    expect((await b.call(own.DELETE, { method: 'DELETE', body: { id } })).status).toBe(404);
    for (const [who, status] of [[anna, 200], [boss, 200], [lena, 200], [bert, 404], [nina, 404]] as const) expect((await look(who, id)).status, who).toBe(status);
    const res = (await look(anna, id)).res;
    expect(Object.fromEntries(res.headers)).toMatchObject({ 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
    await b.as(null);
    expect((await b.call(receipt.GET, { params: { id } })).status).toBe(401);
    // another company
    const { rows: org } = await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('andere', 'Andere') returning id`);
    const { rows: user } = await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name, role) values ($1, 'x@andere.at', 'Xaver', 'employee') returning id`, [org[0].id]);
    const { rows } = await b.db.query<{ id: string }>(`insert into zt_expenses (org_id, user_id, date, kind, purpose, amount, mime, size_bytes, sha256, content) values ($1,$2,$3,'other','Fremd',5,'image/jpeg',5,'x',$4) returning id`, [org[0].id, user[0].id, D(3), JPEG()]);
    expect((await look(boss, rows[0].id)).status).toBe(404);
    expect((await act({ action: 'reopen', id: rows[0].id, refused: null })).status).toBe(409);
    expect((await pay('direct', [{ userId: user[0].id, expenses: [{ id: rows[0].id, version: 'x' }] }])).status).toBe(409);
  });
});

describe('the office', () => {
  it('pays with the wage: one item for each person, and never a second time', async () => {
    await enter(anna);
    await enter(anna, { amount: 0.1, kind: 'parking', purpose: 'Parken' }, JPEG('p'));
    await enter(bert, { amount: 7 }, JPEG('q'));
    expect((await open()).people.map((p) => [p.name, p.amount, p.contract, p.typed])).toEqual([['Anna Arm', 25, true, null], ['Bert Bein', 7, true, null]]);
    const chosen = await picks();
    expect((await pay('wage', chosen)).body).toMatchObject({ count: 2 });
    expect(await paid()).toEqual(['Anna Arm 4100 Auslagenersatz 25 eur', 'Bert Bein 4100 Auslagenersatz 7 eur']);
    expect((await pay('wage', chosen)).status).toBe(409);
    expect((await pay('direct', chosen)).status).toBe(409);
    expect((await open()).people).toEqual([]);
    const [x] = await expenses(anna);
    expect(x.state).toBe('paid');
    await b.as(anna);
    expect((await b.call(own.DELETE, { method: 'DELETE', body: { id: x.id } })).status).toBe(409);
    expect((await enter(anna, { id: x.id, amount: 99 })).status).toBe(409);
    // taken out of the wage again, they are open again
    const item = (await payItems(b.db, await b.session(boss), YEAR, MONTH)).find((i) => i.userId === anna)!;
    await b.as(boss);
    expect((await b.call(items.DELETE, { method: 'DELETE', body: { id: item.id } })).body.labels).toEqual(['Auslagenersatz']);
    expect((await open()).people.map((p) => [p.name, p.expenses.length])).toEqual([['Anna Arm', 2]]);
  });

  it('or marks them as given back, and can take that back', async () => {
    const { id } = (await enter(anna)).body.expense;
    expect((await pay('direct')).body).toEqual({ count: 1, late: null });
    expect(await paid()).toEqual([]);
    const now = await open();
    expect(now.people).toEqual([]);
    expect(now.settled).toEqual([{ id, name: 'Anna Arm', purpose: EXPENSE.purpose, amount: 24.9, on: TODAY }]);
    expect((await enter(anna, { id, amount: 99 })).status).toBe(409);
    expect((await act({ action: 'reopen', id, refused: null })).status).toBe(200);
    expect((await act({ action: 'reopen', id, refused: null })).status).toBe(409);
    expect((await open()).people).toHaveLength(1);
  });

  it('only pays what it looked at', async () => {
    const { id } = (await enter(anna)).body.expense;
    const chosen = await picks();
    await enter(anna, { id }, JPEG('another receipt'));
    expect((await pay('wage', chosen)).status).toBe(409);
    expect((await act({ action: 'refuse', id, version: chosen[0].expenses[0].version, reason: 'x' })).status).toBe(409);
    expect(await paid()).toEqual([]);
  });

  it('without a contract in the month only directly', async () => {
    await enter(anna);
    await b.db.query(`update zt_users set employment = employment || '{"startDate":"2099-01-01"}'::jsonb where id = $1`, [anna]);
    expect((await open()).people[0].contract).toBe(false);
    expect((await pay('wage')).status).toBe(400);
    expect((await pay('direct')).status).toBe(200);
    await b.db.query(`update zt_users set employment = employment || '{"startDate":"2026-09-01"}'::jsonb where id = $1`, [anna]);
  });

  it('gives one back with the reason; after a change it is open again', async () => {
    const x = (await enter(anna)).body.expense;
    expect((await act({ action: 'refuse', id: x.id, version: x.version, reason: ' ' })).status).toBe(400);
    expect((await act({ action: 'refuse', id: x.id, version: x.version, reason: 'Der Beleg ist nicht lesbar.' })).body).toEqual({ told: true });
    const [sent] = mail.getLastMails();
    expect(sent.subject).toContain('Eine Auslage wurde nicht übernommen');
    expect(sent.text).toContain('Der Beleg ist nicht lesbar.');
    expect(JSON.stringify(sent)).toContain(`/app/auslagen?m=${D(3).slice(0, 7)}`);
    expect((await open()).people).toEqual([]);
    expect((await expenses(anna))[0]).toMatchObject({ state: 'refused', refused: 'Der Beleg ist nicht lesbar.' });
    expect((await open()).returned).toEqual([{ id: x.id, text: `Anna Arm: ${EXPENSE.purpose}, 24,90 €`, reason: 'Grund: Der Beleg ist nicht lesbar.', refused: 'Der Beleg ist nicht lesbar.' }]);
    await enter(anna, { id: x.id }, JPEG('sharp'));
    expect((await open()).people).toHaveLength(1);
    // turned down by mistake: the office opens it itself
    const again = (await expenses(anna))[0];
    await act({ action: 'refuse', id: x.id, version: again.version, reason: 'Falsch' });
    expect((await act({ action: 'reopen', id: x.id, refused: 'Der Beleg ist nicht lesbar.' })).status).toBe(409); // an old page
    expect((await act({ action: 'reopen', id: x.id, refused: 'Falsch' })).status).toBe(200);
    expect([(await open()).people.length, (await open()).returned]).toEqual([1, []]);
  });

  it('sees what looks wrong: the same receipt twice, and what was typed already', async () => {
    await enter(anna);
    await enter(bert, { amount: 3 }); // the same photo
    expect((await open()).people.map((p) => p.expenses.map((x) => x.twice))).toEqual([[true], [true]]);
    await b.db.query(`delete from zt_expenses where user_id = $1`, [bert]);
    // paid already in another month
    await b.db.query(`insert into zt_expenses (org_id, user_id, date, kind, purpose, amount, mime, size_bytes, sha256, content, settled_on) select org_id, user_id, date - 40, kind, purpose, amount, mime, size_bytes, sha256, content, date from zt_expenses where user_id = $1`, [anna]);
    expect((await open()).people[0].expenses[0].twice).toBe(true);
    await b.db.query(`insert into zt_pay_items (org_id, user_id, year, month, label, code, qty, unit, allowance) values ($1,$2,$3,$4,'Belegschaftsprämie','',100,'eur',null), ($1,$2,$3,$4,'Kilometergeld','4100',52,'eur',$5)`, [b.orgId, anna, YEAR, MONTH, TRIP_ITEMS]);
    expect((await open()).people[0].typed).toBeNull(); // mileage with the same number has a card of its own
    await b.db.query(`insert into zt_pay_items (org_id, user_id, year, month, label, code, qty, unit) values ($1,$2,$3,$4,'Spesen März','',60,'eur')`, [b.orgId, anna, YEAR, MONTH]);
    expect((await open()).people[0].typed).toBe('60,00 €');
    const [ny, nm] = MONTH === 12 ? [YEAR + 1, 1] : [YEAR, MONTH + 1];
    expect((await open(ny, nm)).earlier).toEqual([FIRST.slice(0, 7)]);
  });

  it('is for admins; payroll looks, managers do not', async () => {
    const x = (await enter(anna)).body.expense;
    for (const who of [anna, nina, lena]) {
      expect((await pay('wage', [{ userId: anna, expenses: [{ id: x.id, version: x.version }] }], who)).status).toBe(401);
      expect((await act({ action: 'refuse', id: x.id, version: x.version, reason: 'x' }, who)).status).toBe(401);
      expect((await act({ action: 'reopen', id: x.id, refused: null }, who)).status).toBe(401);
      expect((await b.call(office.PATCH, { method: 'PATCH', body: { on: false, code: '' } })).status).toBe(401);
    }
    for (const [who, status] of [[lena, 200], [boss, 200], [nina, 401], [anna, 401]] as const) {
      await b.as(who);
      expect((await b.call(list.GET, { url: `/?year=${YEAR}&month=${MONTH}&all=1` })).status, who).toBe(status);
    }
  });
});

it('the ZIP has the list and every receipt under the name that stands there', async () => {
  await enter(anna);
  await enter(anna, { purpose: 'Ohne Beleg', date: D(4), amount: 5 }, null);
  await enter(bert, { purpose: 'Übernachtung Wörgl', kind: 'lodging', amount: 89 }, JPEG('hotel'));
  await pay('direct');
  await b.as(lena);
  const res = await b.call(list.GET, { url: `/?year=${YEAR}&month=${MONTH}&all=1` });
  const files = unzip(Buffer.from(await res.res.arrayBuffer()));
  const names = [...files.keys()];
  expect(names).toEqual([`Auslagen_Probe_GmbH_${FIRST.slice(0, 7)}.xlsx`, `Belege/001_${D(3)}_Anna_Arm_Schrauben_fur_Kunde_Huber.jpg`, `Belege/002_${D(3)}_Bert_Bein_Ubernachtung_Worgl.jpg`]);
  expect(files.get(names[2])).toEqual(JPEG('hotel'));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(files.get(names[0])! as never);
  const rows = (sheet: string) => wb.getWorksheet(sheet)!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(1));
  expect(rows('Auslagen').map((r) => [r[0], r[4], r[5]])).toEqual([['Anna Arm', 24.9, names[1].slice(7)], ['Anna Arm', 5, 'fehlt'], ['Bert Bein', 89, names[2].slice(7)]]);
  expect(rows('Summen').map((r) => r.slice(1))).toEqual([['Anna Arm', 2, 29.9, 0], ['Bert Bein', 1, 89, 0]]);
  expect(await exportSize(b.db, b.orgId)).toMatchObject({ documents: 2, bytes: JPEG().length + JPEG('hotel').length });
  await b.as(bert);
  const mine = unzip(Buffer.from(await (await b.call(list.GET, { url: `/?year=${YEAR}` })).res.arrayBuffer()));
  expect(mine.size).toBe(2);
});
