/** Business journeys: entered by the person, looked at by the office, days and nights paid once with the other items of the month. */
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as items from '@/app/api/admin/pay-items/route';
import * as office from '@/app/api/admin/journeys/route';
import * as list from '@/app/api/export/journeys/route';
import * as own from '@/app/api/journeys/route';
import { USUAL } from '@/domain/journeys';
import { addDays, monthRange, toISODate } from '@/domain/time';
import { listJourneys, openJourneys } from '@/lib/journeys';
import * as mail from '@/lib/mail';
import { payItems } from '@/lib/pay-items';
import { prevMonth } from '@/lib/period';

let b: Bench;
let boss: string, nina: string, lena: string, anna: string, bert: string;
const TODAY = toISODate(new Date(), 'Europe/Vienna');
// the month before: all of it is over
const [YEAR, MONTH] = prevMonth(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)));
const { from: FIRST, to: LAST } = monthRange(YEAR, MONTH);
const D = (n: number) => addDays(FIRST, n - 1);
const JOURNEY = { fromDate: D(3), fromTime: '08:00', toDate: D(4), toTime: '20:00', destination: 'Linz', country: null, purpose: 'Kunde Huber', nights: 1, meals: { [D(3)]: 1 } };

const enter = async (who: string, more: object = {}) => {
  await b.as(who);
  return b.call(own.POST, { body: { ...JOURNEY, ...more } });
};
const rates = async (more: object = {}) => {
  await b.as(boss);
  return b.call(office.PATCH, { method: 'PATCH', body: { ...USUAL, on: true, dayCode: '3100', nightCode: '3110', ...more } });
};
const open = async (year = YEAR, month = MONTH) => openJourneys(b.db, await b.session(boss), year, month);
const picks = async (abroad = { day: 50, night: 30 }) => (await open()).people.map((p) => ({ userId: p.userId, journeys: p.journeys.map((j) => ({ id: j.id, version: j.version, ...(j.worth ?? abroad) })) }));
const pay = async (chosen?: object[], who = boss) => {
  const body = { action: 'pay', year: YEAR, month: MONTH, picks: chosen ?? (await picks()) };
  await b.as(who);
  return b.call(office.POST, { body });
};
const refuse = async (id: string, version: string, reason = 'Bitte prüfen.') => {
  await b.as(boss);
  return b.call(office.POST, { body: { action: 'refuse', id, version, reason } });
};
const paid = async () => (await payItems(b.db, await b.session(boss), YEAR, MONTH)).map((i) => `${i.name} ${i.code} ${i.label} ${i.qty} ${i.unit}`);
const journeys = (who: string) => listJourneys(b.db, b.orgId, '1900-01-01', '9999-12-31', [who]);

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
  for (const t of ['zt_journeys', 'zt_pay_items', 'zt_absences', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await rates();
});

describe('entering', () => {
  it('keeps what is needed, once for a form that is sent twice', async () => {
    const request = randomUUID();
    const first = await enter(anna, { request, meals: { [D(3)]: 1, [D(9)]: 2 } });
    expect(first.body.journey).toMatchObject({ ...JOURNEY, paid: false, refused: null, dayAmount: null }); // the ninth is no day of it
    const { id } = first.body.journey;
    expect((await enter(anna, { request })).body.journey.id).toBe(id);
    expect((await enter(anna, { request, destination: 'Graz' })).body.journey).toMatchObject({ id, destination: 'Graz' });
    expect(await journeys(anna)).toHaveLength(1);
    await pay();
    expect((await enter(anna, { request, destination: 'Graz' })).status).toBe(200); // nothing new in it
    expect((await enter(anna, { request, destination: 'Wels' })).status).toBe(409);
  });

  it('only what has been and can be true', async () => {
    const bad: Array<[object, number]> = [
      [{ toDate: D(3), toTime: '08:00' }, 400],
      [{ toDate: D(2) }, 400],
      [{ toDate: addDays(TODAY, 1), fromDate: TODAY }, 400],
      [{ fromDate: addDays(TODAY, -400), toDate: addDays(TODAY, -399) }, 400],
      [{ fromDate: addDays(TODAY, -100), toDate: addDays(TODAY, -30) }, 400],
      [{ nights: 2 }, 400],
      [{ purpose: ' ' }, 400],
    ];
    for (const [more, status] of bad) expect((await enter(anna, more)).status, JSON.stringify(more)).toBe(status);
    expect(await journeys(anna)).toHaveLength(0);
  });

  it('never two at the same time, also when both arrive at once', async () => {
    expect((await enter(anna)).status).toBe(200);
    expect((await enter(anna, { fromDate: D(4), fromTime: '19:59', toDate: D(5), nights: 0 })).status).toBe(409);
    expect((await enter(anna, { fromDate: D(4), fromTime: '20:00', toDate: D(5), nights: 0 })).status).toBe(200);
    expect((await enter(bert)).status).toBe(200);
    await b.as(anna);
    const both = await Promise.all([1, 2].map(() => b.call(own.POST, { body: { ...JOURNEY, fromDate: D(10), toDate: D(10), nights: 0, meals: {} } })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('changes and deletes the own ones, as long as they are not paid', async () => {
    const { id } = (await enter(anna)).body.journey;
    expect((await enter(bert, { id })).status).toBe(404);
    expect((await b.call(own.DELETE, { method: 'DELETE', body: { id } })).status).toBe(404);
    expect((await enter(anna, { id, toTime: '18:00' })).body.journey.toTime).toBe('18:00'); // does not clash with itself
    await pay();
    expect((await enter(anna, { id })).status).toBe(409);
    expect((await b.call(own.DELETE, { method: 'DELETE', body: { id } })).status).toBe(409);
  });

  it('only where the company wants it, with a contract, and nights only where they are paid', async () => {
    expect((await enter(lena)).status).toBe(403);
    await b.db.query(`update zt_users set employment = employment || jsonb_build_object('startDate', $2::text) where id = $1`, [bert, D(4)]);
    expect((await enter(bert)).status).toBe(400);
    await b.db.query(`update zt_users set employment = employment - 'startDate' where id = $1`, [bert]);
    await rates({ night: 0 });
    expect((await enter(anna)).status).toBe(400);
    expect((await enter(anna, { country: 'Italien' })).status).toBe(200);
    const { id } = (await enter(anna, { fromDate: D(10), toDate: D(10), nights: 0, meals: {} })).body.journey;
    await rates({ on: false });
    expect((await enter(anna, { fromDate: D(12), toDate: D(12), nights: 0, meals: {} })).status).toBe(403);
    expect((await enter(anna, { id, fromDate: D(11), toDate: D(11), nights: 0, meals: {} })).status).toBe(200); // what is there can be put right
  });
});

describe('taking over', () => {
  it('gives payroll the days and the nights, once', async () => {
    await enter(anna); // 30 − 15 and 30
    await enter(anna, { fromDate: D(10), toDate: D(10), toTime: '12:30', nights: 0, meals: {} }); // 5 twelfths
    expect(await pay()).toMatchObject({ status: 200, body: { count: 1, items: 2, late: null } });
    expect(await paid()).toEqual(['Anna Arm 3100 Taggeld 57.5 eur', 'Anna Arm 3110 Nächtigungsgeld 17 eur']);
    expect((await open()).people).toEqual([]);
    expect((await journeys(anna)).map((j) => [j.paid, j.dayAmount, j.nightAmount])).toEqual([[true, 45, 17], [true, 12.5, 0]]);
    // later rates change nothing about it
    await rates({ day: 60 });
    expect((await journeys(anna))[0].dayAmount).toBe(45);
  });

  it('two clicks at once pay once', async () => {
    await enter(anna);
    const chosen = await picks();
    await b.as(boss);
    const both = await Promise.all([1, 2].map(() => b.call(office.POST, { body: { action: 'pay', year: YEAR, month: MONTH, picks: chosen } })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await paid()).toHaveLength(2);
  });

  it('only as it was looked at: journey, rates and amounts', async () => {
    const { id, version } = (await enter(anna)).body.journey;
    const before = await picks();
    await enter(anna, { id, purpose: 'Kunde Maier' });
    expect((await pay(before)).status).toBe(409);
    expect((await refuse(id, version)).status).toBe(409);
    const now = await picks();
    await rates({ day: 24 });
    expect((await pay(now)).status).toBe(409);
    expect((await pay((await picks()).map((p) => ({ ...p, journeys: p.journeys.map((j) => ({ ...j, day: 500 })) })))).status).toBe(409);
    expect(await paid()).toEqual([]);
  });

  it('abroad the office enters what the country is worth', async () => {
    await enter(anna, { country: 'Italien' });
    expect((await open()).people[0].journeys[0].worth).toBeNull();
    expect((await pay(await picks({ day: 71.6, night: 27.9 }))).status).toBe(200);
    expect(await paid()).toEqual(['Anna Arm 3100 Taggeld 71.6 eur', 'Anna Arm 3110 Nächtigungsgeld 27.9 eur']);
  });

  it('abroad there may be nothing to pay', async () => {
    const { id } = (await enter(anna, { country: 'Italien' })).body.journey;
    await enter(anna, { fromDate: D(10), toDate: D(10), nights: 0, meals: {} });
    // next to one at home it is settled along with it
    expect((await pay(await picks({ day: 0, night: 0 }))).body).toMatchObject({ count: 1, items: 1 });
    expect(await paid()).toEqual(['Anna Arm 3100 Taggeld 30 eur']);
    expect((await journeys(anna)).map((j) => [j.paid, j.dayAmount])).toEqual([[true, 0], [true, 30]]);
    const [item] = await payItems(b.db, await b.session(boss), YEAR, MONTH);
    await b.as(boss);
    await b.call(items.DELETE, { method: 'DELETE', body: { id: item.id } });
    expect((await open()).people[0].journeys).toHaveLength(2);
    // on its own nothing goes to payroll, and it is off the list until the person changes it
    await b.db.query(`delete from zt_journeys where id <> $1`, [id]);
    const chosen = await picks({ day: 0, night: 0 });
    expect((await pay(chosen)).body).toEqual({ count: 1, items: 0, late: null });
    expect((await pay(chosen)).status).toBe(409);
    expect(await paid()).toEqual([]);
    expect((await open()).people).toEqual([]);
    expect((await journeys(anna))[0]).toMatchObject({ paid: false, nothingDue: true });
    // a mistake is undone in the office
    expect((await open()).returned).toEqual([{ id, text: expect.stringContaining('Anna Arm'), reason: 'Abgeschlossen, nichts zu zahlen', refused: null }]);
    await b.as(boss);
    expect((await b.call(office.POST, { body: { action: 'reopen', id, refused: null } })).status).toBe(200);
    expect([(await open()).people.length, (await open()).returned]).toEqual([1, []]);
    expect((await pay(await picks({ day: 0, night: 0 }))).status).toBe(200);
    await enter(anna, { id, country: 'Italien', purpose: 'Messe' });
    expect((await open()).people).toHaveLength(1);
  });

  it('one that was given back is not opened next to a new one for the same time', async () => {
    const { id, version } = (await enter(anna)).body.journey;
    await b.as(boss);
    await b.call(office.POST, { body: { action: 'refuse', id, version, reason: 'Ziel fehlt' } });
    const again = (await enter(anna, { destination: 'Linz, Hafen' })).body.journey;
    await enter(bert); // of somebody else it does not matter
    await b.as(boss);
    const reopen = () => b.call(office.POST, { body: { action: 'reopen', id, refused: 'Ziel fehlt' } });
    const no = await reopen();
    expect([no.status, no.body.error]).toEqual([409, expect.stringContaining('Linz, Hafen')]);
    expect((await open()).returned).toHaveLength(1);
    await b.db.query(`delete from zt_journeys where id = $1`, [again.id]);
    expect((await reopen()).status).toBe(200);
    expect((await open()).returned).toEqual([]);
  });

  it('one that ends at midnight counts for the month before, with its last night', async () => {
    expect((await enter(anna, { fromDate: addDays(LAST, -1), toDate: addDays(LAST, 1), toTime: '00:00', nights: 2, meals: {} })).status).toBe(200);
    expect((await open()).people[0].journeys[0].worth).toEqual({ day: 60, night: 34 });
    expect((await pay()).status).toBe(200);
  });

  it('taking one of the items out again takes the other along and opens the journeys', async () => {
    await enter(anna);
    await enter(bert);
    await pay();
    const [day] = await payItems(b.db, await b.session(boss), YEAR, MONTH);
    await b.as(boss);
    expect((await b.call(items.DELETE, { method: 'DELETE', body: { id: day.id } })).body.labels.sort()).toEqual(['Nächtigungsgeld', 'Taggeld']);
    expect((await paid()).every((x) => x.startsWith('Bert'))).toBe(true);
    expect((await open()).people.map((p) => p.name)).toEqual(['Anna Arm']);
    // not once payroll has one of them
    const [, night] = await payItems(b.db, await b.session(boss), YEAR, MONTH);
    await b.db.query(`update zt_pay_items set reported_at = now() where id = $1`, [night.id]);
    const other = (await payItems(b.db, await b.session(boss), YEAR, MONTH)).find((i) => i.id !== night.id)!;
    expect((await b.call(items.DELETE, { method: 'DELETE', body: { id: other.id } })).status).toBe(409);
    expect(await paid()).toHaveLength(2);
  });

  it('is not copied into the next month', async () => {
    await enter(anna);
    await pay();
    await b.as(boss);
    const [y, m] = [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7))];
    expect((await b.call(items.POST, { body: { action: 'copy', year: y, month: m } })).body).toEqual({ count: 0, left: 0, counted: 2 });
  });

  it('points out what needs a look', async () => {
    await enter(anna);
    await enter(anna, { fromDate: D(4), fromTime: '21:00', toDate: D(5), nights: 0, meals: {} });
    await enter(bert);
    await enter(bert, { fromDate: D(20), toDate: D(20), toTime: '10:00', nights: 0, meals: {} }); // two hours are worth nothing
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,'vacation','approved'), ($1,$2,$4,$4,'vacation','requested')`, [b.orgId, bert, D(4), D(3)]);
    await b.as(boss);
    await b.call(items.POST, { body: { action: 'add', year: YEAR, month: MONTH, userIds: [anna], label: 'Diäten', qty: 60, unit: 'eur' } });
    await b.db.query(`insert into zt_pay_items (org_id, user_id, year, month, label, code, qty, unit, allowance) values ($1,$2,$3,$4,'Taggeld Baustelle','',20,'eur',gen_random_uuid())`, [b.orgId, bert, YEAR, MONTH]);
    const { people } = await open();
    expect(people.map((p) => [p.name, p.contract, p.typed, p.journeys.map((j) => [j.shared, !!j.absent])])).toEqual([
      ['Anna Arm', true, '60,00 €', [[true, false], [true, false]]],
      ['Bert Bein', true, '20,00 €', [[false, true]]],
    ]);
    const [y, m] = LAST < TODAY ? [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7))] : [YEAR, MONTH];
    expect((await open(y, m)).earlier).toEqual([FIRST.slice(0, 7)]);
  });

  it('sends one back with the reason, and it is open again once it is put right', async () => {
    const { id, version } = (await enter(anna)).body.journey;
    expect((await refuse(id, version, ' ')).status).toBe(400);
    expect((await refuse(id, version, 'Der Kunde hat das Essen bezahlt.')).body).toEqual({ told: true });
    expect(mail.getLastMails()[0]).toMatchObject({ subject: expect.stringContaining('Eine Dienstreise wurde nicht übernommen') });
    expect(mail.getLastMails()[0].text).toContain('Der Kunde hat das Essen bezahlt.');
    expect((await open()).people).toEqual([]);
    expect((await open()).returned.map((x) => x.reason)).toEqual(['Grund: Der Kunde hat das Essen bezahlt.']);
    expect((await enter(anna, { id, meals: { [D(3)]: 2 } })).body.journey.refused).toBeNull();
    expect((await open()).people[0].journeys[0].worth).toEqual({ day: 30, night: 17 });
  });
});

describe('who sees what', () => {
  it('the office decides, managers and employees do not', async () => {
    const { id, version } = (await enter(anna)).body.journey;
    const chosen = await picks();
    for (const who of [anna, nina, lena]) {
      expect((await pay(chosen, who)).status, who).toBe(401);
      expect((await b.call(office.POST, { body: { action: 'refuse', id, version, reason: 'x' } })).status).toBe(401);
      expect((await b.call(office.PATCH, { method: 'PATCH', body: USUAL })).status).toBe(401);
    }
  });

  it('the workbook holds the own ones, or those of everybody for admins and payroll', async () => {
    await enter(anna, { destination: '=1+1' });
    await enter(bert, { country: 'Italien' });
    await b.db.query(`update zt_users set active = false where id = $1`, [bert]);
    const get = async (who: string, q: string) => {
      await b.as(who);
      const { status, res } = await b.call(list.GET, { method: 'GET', url: `/x?year=${YEAR}&month=${MONTH}${q}` });
      if (status !== 200) return status;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await res.arrayBuffer());
      return wb.getWorksheet('Dienstreisen')!.getSheetValues().slice(2).map((r) => (r as unknown[]).slice(1));
    };
    const all = (await get(lena, '&all=1')) as unknown[][];
    expect(all.map((r) => r[0])).toEqual(['Anna Arm', 'Bert Bein']);
    expect(all[0].slice(5, 15)).toEqual([36, '=1+1', 'Inland', 'Kunde Huber', 24, 1, 45, 1, 17, 'offen']);
    expect(all[1][14]).toBe('offen, Satz für das Ausland fehlt');
    expect(await get(anna, '')).toHaveLength(1);
    expect(await get(nina, '&all=1')).toBe(401);
    expect(await get(nina, '')).toBe(404);
    await b.db.query(`update zt_users set active = true where id = $1`, [bert]);
  });
});
