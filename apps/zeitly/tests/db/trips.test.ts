/** Trips in the own vehicle: entered by the person, looked at by the office, paid once with the other items of the month. */
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as items from '@/app/api/admin/pay-items/route';
import * as office from '@/app/api/admin/trips/route';
import * as log from '@/app/api/export/trips/route';
import * as payroll from '@/app/api/export/payroll/route';
import * as own from '@/app/api/trips/route';
import { OFFICIAL } from '@/domain/trips';
import { addDays, toISODate } from '@/domain/time';
import * as mail from '@/lib/mail';
import { payItems } from '@/lib/pay-items';
import { listTrips, openTrips } from '@/lib/trips';

let b: Bench;
let boss: string, nina: string, lena: string, anna: string, bert: string;
const TODAY = toISODate(new Date(), 'Europe/Vienna');
const [YEAR, MONTH] = [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7))];
const DAY = `${TODAY.slice(0, 7)}-01`;
const TRIP = { date: DAY, origin: 'Büro', destination: 'Linz', roundTrip: true, purpose: 'Kunde Huber', vehicle: 'car', km: 100, passengers: 1, odometer: 45_000 };

const enter = async (who: string, more: object = {}) => {
  await b.as(who);
  return b.call(own.POST, { body: { ...TRIP, ...more } });
};
const rates = async (more: object = {}) => {
  await b.as(boss);
  return b.call(office.PATCH, { method: 'PATCH', body: { ...OFFICIAL, on: true, code: '3010', ...more } });
};
const open = async (month = MONTH, year = YEAR) => openTrips(b.db, await b.session(boss), year, month);
const picks = async () => (await open()).people.map((p) => ({ userId: p.userId, trips: p.trips.map(({ id, version }) => ({ id, version })), amount: p.amount }));
const pay = async (list?: object[], who = boss) => {
  const chosen = list ?? (await picks());
  await b.as(who);
  return b.call(office.POST, { body: { action: 'pay', year: YEAR, month: MONTH, picks: chosen } });
};
const paid = async () => (await payItems(b.db, await b.session(boss), YEAR, MONTH)).map((i) => `${i.name} ${i.code} ${i.label} ${i.qty} ${i.unit}`);
const trips = (who: string) => listTrips(b.db, b.orgId, '1900-01-01', '9999-12-31', [who]);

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
  for (const t of ['zt_trips', 'zt_pay_items', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await rates();
});

describe('entering', () => {
  it('keeps what a logbook needs, once for a form that is sent twice', async () => {
    const request = randomUUID();
    const first = await enter(anna, { request });
    expect(first.body.trip).toMatchObject({ ...TRIP, paid: false, refused: null, amount: null });
    expect((await enter(anna, { request })).body.trip.id).toBe(first.body.trip.id);
    expect(await trips(anna)).toHaveLength(1);
  });

  it('a form put right after a lost answer changes the trip that got through', async () => {
    const request = randomUUID();
    const { id } = (await enter(anna, { request, km: 10 })).body.trip;
    expect((await enter(anna, { request, km: 100, destination: 'Graz' })).body.trip).toMatchObject({ id, km: 100, destination: 'Graz' });
    expect(await trips(anna)).toHaveLength(1);
    await pay();
    expect((await enter(anna, { request, km: 100, destination: 'Graz' })).status).toBe(200); // nothing new in it
    expect((await enter(anna, { request, km: 500 })).status).toBe(409);
  });

  it('only for days with a contract, with vehicles that are paid for, and not by payroll', async () => {
    await b.db.query(`update zt_users set employment = employment || jsonb_build_object('startDate', $2::text) where id = $1`, [bert, TODAY]);
    expect((await enter(bert, { date: addDays(TODAY, -1) })).status).toBe(400);
    expect((await enter(bert, { date: TODAY })).status).toBe(200);
    await b.db.query(`update zt_users set employment = employment - 'startDate' where id = $1`, [bert]);
    expect((await enter(lena)).status).toBe(403);
    await rates({ bike: 0 });
    expect((await enter(anna, { vehicle: 'bike' })).status).toBe(403);
  });

  it('leaves out characters that no workbook can hold', async () => {
    expect((await enter(anna, { destination: 'Li\uFFFEnz\u0001 \uD83D\uDE97\uD83D' })).body.trip.destination).toBe('Linz 🚗');
  });

  it('is for trips that were made, and where the company wants it', async () => {
    expect((await enter(anna, { date: addDays(TODAY, 1) })).status).toBe(400);
    expect((await enter(anna, { date: `${YEAR - 2}-12-31` })).status).toBe(400);
    expect((await enter(anna, { km: 0 })).status).toBe(400);
    expect((await enter(anna, { purpose: ' ' })).status).toBe(400);
    await rates({ on: false });
    expect((await enter(anna)).status).toBe(403);
  });

  it('nobody goes along on a bicycle, which has no odometer either', async () => {
    expect((await enter(anna, { vehicle: 'bike', km: 5 })).body.trip).toMatchObject({ passengers: 0, odometer: null });
  });

  it('can be changed and deleted by the person alone, until it is paid', async () => {
    const { id } = (await enter(anna)).body.trip;
    expect((await enter(bert, { id, km: 1 })).status).toBe(404);
    expect((await b.call(own.DELETE, { method: 'DELETE', body: { id } })).status).toBe(404);
    expect((await enter(anna, { id, km: 50 })).body.trip.km).toBe(50);
    await pay();
    expect((await enter(anna, { id, km: 60 })).status).toBe(409);
    expect((await b.call(own.DELETE, { method: 'DELETE', body: { id } })).status).toBe(409);
    expect((await trips(anna))[0]).toMatchObject({ km: 50, paid: true });
  });
});

describe('taking over', () => {
  it('makes one item for each person, and only once', async () => {
    await enter(anna);
    await enter(anna, { km: 7.5, passengers: 0 });
    await enter(bert, { vehicle: 'bike', km: 10 });
    const list = await picks();
    expect(list.map((p) => p.amount)).toEqual([68.75, 2.5]);
    expect((await pay(list)).body).toEqual({ count: 2, late: null });
    expect(await paid()).toEqual(['Anna Arm 3010 Kilometergeld 68.75 eur', 'Bert Bein 3010 Kilometergeld 2.5 eur']);
    expect((await open()).people).toEqual([]);
    expect((await pay(list)).status).toBe(409);
    expect(await paid()).toHaveLength(2);
    // it stands in the files like every other item
    const csv = await (await b.call(payroll.GET, { method: 'GET', url: `/x?year=${YEAR}&month=${MONTH}&format=csv` })).res.text();
    expect(csv).toContain('3010;Kilometergeld;68,75;Euro');
  });

  it('pays what was looked at: not after a change of the trip or of the rates', async () => {
    const { id } = (await enter(anna)).body.trip;
    const seen = await picks();
    await enter(anna, { id, km: 300 });
    expect((await pay(seen)).status).toBe(409);
    const again = await picks();
    await rates({ car: 0.42 });
    expect((await pay(again)).status).toBe(409);
    expect(await paid()).toEqual([]);
    expect((await trips(anna))[0].paid).toBe(false);
  });

  it('pays and turns down a trip only as it was looked at, though the amount is the same', async () => {
    const { id, version } = (await enter(anna)).body.trip;
    const seen = await picks();
    await enter(anna, { id, destination: 'Badesee', purpose: 'privat' });
    expect((await pay(seen)).status).toBe(409);
    expect((await b.call(office.POST, { body: { action: 'refuse', id, version, reason: 'Linz?' } })).status).toBe(409);
    expect((await trips(anna))[0].refused).toBeNull();
    expect((await pay()).status).toBe(200);
  });

  it('marks who has no contract in the month, and what was typed for it already', async () => {
    await enter(anna);
    await enter(bert);
    await b.db.query(`update zt_users set active = false where id = $1`, [bert]);
    await b.as(boss);
    await b.call(items.POST, { body: { action: 'add', year: YEAR, month: MONTH, userIds: [anna], label: 'Kilometergeld', qty: 50, unit: 'eur' } });
    expect((await open()).people.map((p) => [p.name, p.contract, p.typed])).toEqual([['Anna Arm', true, '50,00 €'], ['Bert Bein', false, null]]);
    // whoever is gone still stands in the logbook of the year
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await (await b.call(log.GET, { method: 'GET', url: `/x?year=${YEAR}&all=1` })).res.arrayBuffer());
    expect(wb.getWorksheet('Summen')!.getColumn(2).values.slice(2)).toEqual(['Anna Arm', 'Bert Bein']);
    await b.db.query(`update zt_users set active = true where id = $1`, [bert]);
  });

  it('asks nothing about vehicles for which the company pays nothing', async () => {
    await enter(anna, { vehicle: 'bike', km: 5 });
    await rates({ bike: 0 });
    expect(await open()).toMatchObject({ people: [], earlier: [], log: { month: true, year: true } });
  });

  it('says what becomes of the amount for a month whose files are out', async () => {
    const [y, m] = MONTH > 2 ? [YEAR, MONTH - 2] : [YEAR - 1, MONTH + 10];
    const old = async () => {
      await enter(anna, { date: `${y}-${String(m).padStart(2, '0')}-10` });
      const list = (await open(m, y)).people.map((p) => ({ userId: p.userId, trips: p.trips.map(({ id, version }) => ({ id, version })), amount: p.amount }));
      await b.as(boss);
      return (await b.call(office.POST, { body: { action: 'pay', year: y, month: m, picks: list } })).body.late;
    };
    expect(await old()).toBe('again');
    await b.db.query(`update zt_pay_items set reported_at = now()`);
    expect(await old()).toBe('next');
    await b.db.query(`delete from zt_pay_items`);
  });

  it('an item that is taken out again leaves the trips open, one that stays keeps its amount', async () => {
    await enter(anna);
    await pay();
    await rates({ car: 1 });
    expect((await trips(anna))[0].amount).toBe(65);
    const [item] = await payItems(b.db, await b.session(boss), YEAR, MONTH);
    await b.call(items.DELETE, { method: 'DELETE', body: { id: item.id } });
    expect((await trips(anna))[0]).toMatchObject({ paid: false, amount: null });
    expect((await picks())[0].amount).toBe(115);
  });

  it('is for admins; payroll looks, managers do not', async () => {
    await enter(anna);
    const list = await picks();
    for (const who of [nina, lena, anna]) expect((await pay(list, who)).status).toBe(401);
    expect(await paid()).toEqual([]);
    const all = async (who: string) => {
      await b.as(who);
      return (await b.call(log.GET, { method: 'GET', url: `/x?year=${YEAR}&all=1` })).status;
    };
    expect([await all(boss), await all(lena), await all(nina), await all(anna)]).toEqual([200, 200, 401, 401]);
  });

  it('names earlier months that are still open', async () => {
    await b.db.query(`insert into zt_trips (org_id, user_id, date, origin, destination, purpose, vehicle, km) values ($1,$2,'2025-03-04','A','B','C','car',10)`, [b.orgId, anna]);
    expect(await open()).toEqual({ people: [], returned: [], earlier: ['2025-03'], log: { month: false, year: false } });
  });
});

describe('turning down', () => {
  it('tells the person why, in their language, and a corrected trip is looked at again', async () => {
    await b.db.query(`update zt_users set lang = 'en' where id = $1`, [anna]);
    const { id, version } = (await enter(anna)).body.trip;
    await b.as(boss);
    const refuse = () => b.call(office.POST, { body: { action: 'refuse', id, version, reason: 'Linz sind hin und zurück 370 km?' } });
    expect((await refuse()).body).toEqual({ told: true });
    expect(mail.getLastMails()[0].text).toContain('did not accept your trip');
    expect(mail.getLastMails()[0].text).toContain('370 km?');
    expect((await refuse()).status).toBe(409);
    expect((await open()).people).toEqual([]);
    expect((await trips(anna))[0].refused).toContain('370');
    // given back by mistake: the office opens it itself, once, and only admins do
    expect((await open()).returned).toEqual([{ id, text: expect.stringMatching(/^Anna .*Linz/), reason: 'Grund: Linz sind hin und zurück 370 km?', refused: 'Linz sind hin und zurück 370 km?' }]);
    const reopen = () => b.call(office.POST, { body: { action: 'reopen', id, refused: 'Linz sind hin und zurück 370 km?' } });
    await b.as(anna);
    expect((await reopen()).status).toBe(401);
    await b.as(boss);
    expect([(await reopen()).status, (await reopen()).status]).toEqual([200, 409]);
    expect([(await open()).people.length, (await open()).returned]).toEqual([1, []]);
    expect((await refuse()).status).toBe(200);
    await enter(anna, { id, km: 370 });
    expect((await open()).people[0].km).toBe(370);
  });
});

describe('logbook', () => {
  it('has a line for each trip with both readings of the odometer, the own ones only', async () => {
    await enter(anna);
    await enter(bert, { destination: 'Graz' });
    await b.as(anna);
    const load = async (url: string) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await (await b.call(log.GET, { method: 'GET', url })).res.arrayBuffer());
      return wb.worksheets.map((ws) => ws.getSheetValues().slice(1).map((r) => (r as unknown[]).slice(1)));
    };
    const [lines, sums] = await load(`/x?year=${YEAR}&month=${MONTH}`);
    expect(lines).toHaveLength(2);
    expect(lines[1].slice(2)).toEqual(['Auto', 'Büro – Linz und zurück', 'Kunde Huber', 45_000, 45_100, 100, 1, 65, 'offen']);
    expect(sums[1].slice(1)).toEqual(['Anna Arm', 1, 100, 65]);
    await b.as(boss);
    expect((await load(`/x?year=${YEAR}&all=1`))[0]).toHaveLength(3);
  });
});
