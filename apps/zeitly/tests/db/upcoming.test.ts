import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { upcoming } from '@/lib/upcoming';

/** What has to be thought of in time, for whoever runs the office. */
let b: Bench;
const TODAY = '2027-03-01';
beforeAll(async () => {
  b = await createBench();
});
afterAll(() => b.close());

const permit = (id: string, until: string, nationality = 'Bosnien') => b.db.query(`insert into zt_employee_profiles (user_id, org_id, data) values ($1,$2,$3)`, [id, b.orgId, JSON.stringify({ person: { nationality }, employment: { workPermitType: 'Rot-Weiß-Rot – Karte', workPermitValidUntil: until } })]);
const list = async () => (await upcoming(b.db, await b.org(), TODAY)).map((x) => [x.name, x.kind, x.date]);

describe('coming up', () => {
  it('names permits, last days and 25 years of service in time', async () => {
    const start = { startDate: '2020-01-01' };
    await permit(await b.addUser('employee', 'Amir Bald', start), '2027-05-30');
    await permit(await b.addUser('employee', 'Bea Später', start), '2027-05-31');
    await permit(await b.addUser('employee', 'Cem Abgelaufen', start), '2027-02-10');
    // leaves before the permit ends, and somebody who has left already
    await permit(await b.addUser('employee', 'Dana Geht', { ...start, endDate: '2027-04-30' }), '2027-05-15');
    await permit(await b.addUser('employee', 'Edi Weg', { ...start, endDate: '2027-02-15' }), '2027-03-15');
    await b.addUser('employee', 'Fini Bleibt', { ...start, endDate: '2027-05-01' });
    await b.addUser('employee', 'Gerda Treu', { startDate: '2002-04-01', vacationDaysPerYear: 25 });
    await permit(await b.addUser('employee', 'Jana Eingebürgert', start), '2027-01-10', 'Österreich');
    await b.addUser('employee', 'Karin Vorher', { startDate: '2002-04-01', vacationDaysPerYear: 25, endDate: '2027-03-20' });
    // long past the day, and still at five weeks
    await b.addUser('employee', 'Ida Übersehen', { startDate: '1998-04-01', vacationDaysPerYear: 25 });
    await b.addUser('employee', 'Hans Sechs', { startDate: '2002-04-01', vacationDaysPerYear: 30 });
    await b.addUser('employee', 'Ida Vier', { startDate: '2002-04-01', workDays: [1, 2, 3, 4], vacationDaysPerYear: 24 });
    expect(await list()).toEqual([
      ['Ida Übersehen', 'service', '2023-04-01'],
      ['Cem Abgelaufen', 'permit', '2027-02-10'],
      ['Karin Vorher', 'last_day', '2027-03-20'],
      ['Gerda Treu', 'service', '2027-04-01'],
      ['Dana Geht', 'last_day', '2027-04-30'],
      ['Amir Bald', 'permit', '2027-05-30'],
    ]);
  });
});
