/** The trade chosen in the first steps enters what its collective agreement usually has, and leaves alone what is there. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as org from '@/app/api/admin/org/route';
import { POST } from '@/app/api/admin/trade/route';
import { allowancesOf } from '@/domain/allowances';
import { orgRules } from '@/lib/org';

let b: Bench;
let boss: string;
beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('owner', 'Berta Boss');
});
afterAll(() => b.close());

const fresh = async (settings: object) => {
  await b.db.query(`update zt_orgs set settings = $2 where id = $1`, [b.orgId, JSON.stringify(settings)]);
  await b.as(boss);
};
const choose = async (body: object) => {
  const r = await b.call(POST, { body });
  return [r.status, (r.body as { added?: string[] }).added];
};
const state = async () => {
  const now = await b.org();
  const { overtimeThresholdWeeklyMinutes: from, fullTimeWeeklyMinutes: full } = orgRules(now);
  return { trade: now.settings.trade, allowances: allowancesOf(now.settings).map((r) => [r.kind, r.amount]), from, full };
};

it('a shop gets its three allowances, and overtime begins after 40 hours', async () => {
  await fresh({ normalWeeklyMinutes: 2310 });
  expect(await choose({ trade: 'Handel' })).toEqual([200, ['Mo–Fr 18:30 bis 20 Uhr', 'Mo–Fr ab 20 Uhr', 'Samstag 13 bis 18 Uhr']]);
  expect(await state()).toEqual({ trade: 'Handel', allowances: [['hours', null], ['hours', null], ['hours', null]], from: 2400, full: 2400 });
  expect((await b.org()).settings.normalWeeklyMinutes).toBe(2310);
  // a second time nothing is there twice
  expect(await choose({ trade: 'Bäckerei' })).toEqual([200, []]);
  expect((await state()).allowances).toHaveLength(3);
});

it('what the company has set for its overtime stays', async () => {
  await fresh({ normalWeeklyMinutes: 2310 });
  expect((await b.call(org.PATCH, { method: 'PATCH', body: { rules: { overtimeThresholdWeeklyMinutes: 2310, fullTimeWeeklyMinutes: 2310 } } })).status).toBe(200);
  await choose({ trade: 'Handel' });
  expect(await state()).toMatchObject({ from: 2310, full: 2310 });
});

it('hotels and restaurants say what a night brings, or enter it later', async () => {
  await fresh({});
  expect(await choose({ trade: 'Gastgewerbe' })).toEqual([200, []]);
  expect(await choose({ trade: 'Gastgewerbe', night: 28.5 })).toEqual([200, ['Nachtarbeitszuschlag']]);
  expect(await state()).toEqual({ trade: 'Gastgewerbe', allowances: [['hospitality', 28.5]], from: 2400, full: 2400 });
  for (const wrong of [{ trade: 'Gastgewerbe', night: 0 }, { trade: 'Gastgewerbe', night: 5000 }, { trade: 'Zirkus' }, {}]) expect((await choose(wrong))[0]).toBe(400);
});

it('another trade changes nothing else, and only admins choose', async () => {
  await fresh({ normalWeeklyMinutes: 2310 });
  expect(await choose({ trade: 'andere' })).toEqual([200, []]);
  expect(await state()).toEqual({ trade: 'andere', allowances: [], from: 2310, full: 2310 });
  await b.as(await b.addUser('manager', 'Nina Lead'));
  expect([401, 403]).toContain((await choose({ trade: 'Handel' }))[0]);
});
