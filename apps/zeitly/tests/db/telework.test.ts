import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { teleworkWithoutAgreement } from '@/lib/telework';

let b: Bench;
const TODAY = '2026-12-15';
const list = async (today = TODAY) => (await teleworkWithoutAgreement(b.db, (await b.org()).id, today)).map((x) => [x.name, x.days]);
/** Works on these days of November, from home unless said otherwise. */
const works = async (user: string, days: number[], change = `location = 'remote'`) => {
  for (const d of days) await b.db.query(`update zt_time_entries set ${change} where id = $1`, [await b.entry(user, `2026-11-${String(d).padStart(2, '0')}`, '08:00', '12:00', 0)]);
};

beforeAll(async () => {
  b = await createBench();
});
afterAll(async () => b.close());

describe('telework without an agreement', () => {
  it('names who works from home regularly, not who does it now and then', async () => {
    const [often, seldom, signed, office] = [await b.addUser('employee', 'Olga Oft'), await b.addUser('employee', 'Selma Selten'), await b.addUser('employee', 'Vera Vertrag', { teleworkAgreement: true }), await b.addUser('employee', 'Bodo Büro')];
    await works(often, [2, 3, 4, 5, 6]);
    await works(seldom, [2, 3, 4, 5]);
    await works(signed, [2, 3, 4, 5, 6]);
    await works(office, [2, 3, 4, 5, 6], `location = 'office'`);
    // twice on the same day is one day; deleted records and being on call do not count
    await b.db.query(`update zt_time_entries set location = 'remote' where id = $1`, [await b.entry(seldom, '2026-11-05', '13:00', '17:00', 0)]);
    await works(seldom, [9], `location = 'remote', deleted_at = now()`);
    await works(seldom, [10], `location = 'remote', type = 'oncall'`);
    expect(await list()).toEqual([['Olga Oft', 5]]);
    // the agreement is there
    await b.db.query(`update zt_users set employment = employment || '{"teleworkAgreement": true}' where id = $1`, [often]);
    expect(await list()).toEqual([]);
  });
  it('looks at the last 90 days and only at people who are still there', async () => {
    const late = await b.addUser('employee', 'Lea Lang');
    await works(late, [16, 17, 18, 19, 20]);
    expect(await list('2026-11-19')).toEqual([]);
    expect(await list('2026-11-20')).toEqual([['Lea Lang', 5]]);
    expect(await list('2027-02-13')).toEqual([['Lea Lang', 5]]);
    expect(await list('2027-02-14')).toEqual([]);
    await b.db.query(`update zt_users set employment = employment || '{"endDate": "2026-12-14"}' where id = $1`, [late]);
    expect(await list('2026-12-14')).toEqual([['Lea Lang', 5]]);
    expect(await list()).toEqual([]);
  });
});
