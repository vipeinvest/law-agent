import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { nextPlanned, planAround } from '@/lib/roster';
import { lastPlaces } from '@/lib/places';

/** What the start page says about the days around today, and where somebody is usually planned. */
let b: Bench;
let eva: string, tom: string;
const shift = (user: string, date: string, location = 'office', start = '08:00') =>
  b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status) values ($1,$2,$3,$4,'16:00',30,$5,'published')`, [b.orgId, user, date, start, location]);
const org = async () => (await b.db.query(`select * from zt_orgs where id = $1`, [b.orgId])).rows[0] as never;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-02T09:00:00Z');
  b = await createBench();
  eva = await b.addUser('employee', 'Eva Frei');
  tom = await b.addUser('employee', 'Tom Voll');
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

describe('the days around today', () => {
  it('a day of last month that is booked is not named as missing at the start of a month', async () => {
    await shift(eva, '2027-01-28');
    await shift(eva, '2027-01-29');
    await b.entry(eva, '2027-01-28', '08:00', '16:00', 30);
    const plan = await planAround(b.db, await org(), eva, '2027-02-02');
    expect([plan['2027-01-28'][0].adoptable, plan['2027-01-29'][0].adoptable]).toEqual([false, true]);
  });
});

describe('the next shift', () => {
  it('is named as soon as it is published, also when it is weeks away; one that falls into a sick leave is not', async () => {
    const ida = await b.addUser('employee', 'Ida Nacht');
    expect(await nextPlanned(b.db, await org(), ida, '2027-02-02')).toBeNull();
    await shift(ida, '2027-02-02');
    await shift(ida, '2027-02-15');
    await shift(ida, '2027-02-22', 'office', '07:00');
    const all = await nextPlanned(b.db, await org(), ida, '2027-02-02');
    expect([all?.date, all?.later.map((d) => [d.date, d.shifts[0].start])]).toEqual(['2027-02-15', [['2027-02-22', '07:00']]]);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-15','2027-02-16','sick','approved')`, [b.orgId, ida]);
    const next = await nextPlanned(b.db, await org(), ida, '2027-02-02');
    expect([next?.date, next?.shifts.map((x) => x.start)]).toEqual(['2027-02-22', ['07:00']]);
    expect(next?.later).toEqual([]);
  });
});

describe('the place somebody was planned at last', () => {
  it('is one that is still offered, under its name of today; nobody is given one without a shift', async () => {
    await b.db.query(`update zt_orgs set settings = settings || '{"places":{"list":["office","site:Filiale Nord","site:Filiale Süd"],"standard":"office","former":[["site:Filiale Alt","site:Filiale Süd"]]}}' where id = $1`, [b.orgId]);
    await shift(tom, '2027-01-25', 'site:Filiale Nord');
    await shift(tom, '2027-01-26', 'site:Filiale Alt');
    await shift(tom, '2027-01-27', 'site:Geschlossen');
    await shift(tom, '2027-02-20', 'site:Filiale Nord');
    const fresh = await b.addUser('employee', 'Neu Hier');
    expect(await lastPlaces(b.db, await org(), [eva, tom, fresh], '2027-02-07')).toEqual({ [eva]: 'office', [tom]: 'site:Filiale Süd' });
  });
});
