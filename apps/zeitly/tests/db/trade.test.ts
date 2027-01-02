/** The trade chosen in the first steps enters what its collective agreement usually has, and leaves alone what is there. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as org from '@/app/api/admin/org/route';
import { POST } from '@/app/api/admin/trade/route';
import { allowancesOf, countAllowance, type Day } from '@/domain/allowances';
import { DEFAULT_PLACES } from '@/domain/places';
import { orgRules } from '@/lib/org';
import { orgPlaces } from '@/lib/places';
import { chooseTrade, opensUpTo40 } from '@/lib/trade';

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
  expect((await b.org()).settings).toMatchObject({ normalWeeklyMinutes: 2310, differenceSurcharge: 'low' });
  // a second time nothing is there twice
  expect(await choose({ trade: 'Bäckerei' })).toEqual([200, []]);
  expect((await state()).allowances).toHaveLength(3);
});

it('what the company has set for its overtime stays', async () => {
  await fresh({ normalWeeklyMinutes: 2310 });
  const save = async (rules: object) => expect((await b.call(org.PATCH, { method: 'PATCH', body: { rules } })).status).toBe(200);
  // the settings page sends every limit, also those that only follow the week: they are not set by that
  await save({ normalWeeklyMinutes: 2310, overtimeThresholdWeeklyMinutes: 2310, fullTimeWeeklyMinutes: 2310 });
  expect(opensUpTo40(await b.org())).toBe(true);
  await save({ overtimeThresholdWeeklyMinutes: 2340, fullTimeWeeklyMinutes: 2310 });
  // the form says so beforehand
  expect(opensUpTo40(await b.org())).toBe(false);
  await choose({ trade: 'Handel' });
  expect(await state()).toMatchObject({ from: 2340, full: 2310 });
  expect((await b.org()).settings.differenceSurcharge).toBeUndefined();
  for (const [week, open] of [[2310, true], [2400, false], [1800, false]] as const) {
    await fresh({ normalWeeklyMinutes: week });
    expect(opensUpTo40(await b.org())).toBe(open);
  }
});

it('chosen in January the allowances count for December, too', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  try {
    await fresh({});
    const from = async (now: string) => {
      await b.db.query(`update zt_orgs set settings = '{}' where id = $1`, [b.orgId]);
      const s = await b.session(boss);
      vi.setSystemTime(new Date(now));
      await chooseTrade(b.db as never, s, { id: boss, email: null, ip: null } as never, { trade: 'Bäckerei' });
      return allowancesOf((await b.org()).settings).map((r) => r.from);
    };
    const year = new Date().getUTCFullYear() + 1;
    expect(new Set(await from(`${year}-01-20T10:00:00Z`))).toEqual(new Set([`${year - 1}-01`]));
    expect(new Set(await from(`${year}-03-20T10:00:00Z`))).toEqual(new Set([`${year}-01`]));
  } finally {
    vi.useRealTimers();
  }
});

it('hotels and restaurants say what a night brings, or enter it later', async () => {
  await fresh({});
  expect(await choose({ trade: 'Gastgewerbe' })).toEqual([200, []]);
  expect(await choose({ trade: 'Gastgewerbe', night: 28.5 })).toEqual([200, ['Nachtarbeitszuschlag']]);
  expect(await state()).toEqual({ trade: 'Gastgewerbe', allowances: [['hospitality', 28.5]], from: 2400, full: 2400 });
  for (const wrong of [{ trade: 'Gastgewerbe', night: 0 }, { trade: 'Gastgewerbe', night: 5000 }, { trade: 'Zirkus' }, {}]) expect((await choose(wrong))[0]).toBe(400);
});

it('what only belongs to one trade goes when another is chosen', async () => {
  await fresh({});
  const rules = async () => (({ youthHospitality, freeSaturday }) => [youthHospitality ?? null, freeSaturday ?? null])((await b.org()).settings as Record<string, unknown>);
  await choose({ trade: 'Gastgewerbe' });
  expect(await rules()).toEqual([true, null]);
  await choose({ trade: 'Handel' });
  expect(await rules()).toEqual([null, true]);
  await choose({ trade: 'Gastgewerbe' });
  expect(await rules()).toEqual([true, null]);
  // the settings page sends every rule, also those that nobody touched
  await fresh({ trade: 'andere' });
  const save = async (on: boolean) => expect((await b.call(org.PATCH, { method: 'PATCH', body: { rules: { youthHospitality: false, freeSaturday: on } } })).status).toBe(200);
  await save(false);
  await choose({ trade: 'Handel' });
  expect(await rules()).toEqual([null, true]);
  // switched off there it is an answer
  await save(false);
  await choose({ trade: 'Handel' });
  expect(await rules()).toEqual([null, false]);
  // said by the company itself: no free Saturday stays no
  await fresh({ trade: 'Handel', freeSaturday: false });
  await choose({ trade: 'andere' });
  expect(await rules()).toEqual([null, false]);
});

it('another trade changes nothing else, and only admins choose', async () => {
  await fresh({ normalWeeklyMinutes: 2310 });
  expect(await choose({ trade: 'andere' })).toEqual([200, []]);
  expect(await state()).toEqual({ trade: 'andere', allowances: [], from: 2310, full: 2310 });
  await b.as(await b.addUser('manager', 'Nina Lead'));
  expect([401, 403]).toContain((await choose({ trade: 'Handel' }))[0]);
});

it('a hotel or restaurant gets the rules for young people in its trade, unless it has said otherwise', async () => {
  for (const [before, trade, after] of [[{}, 'Gastgewerbe', true], [{ youthHospitality: false }, 'Gastgewerbe', false], [{}, 'Handel', false]] as const) {
    await fresh(before);
    await choose({ trade });
    expect(orgRules(await b.org()).youthHospitality, trade).toBe(after);
  }
});

it('a shop gets the rule of the free Saturday, unless it has said otherwise', async () => {
  for (const [before, trade, after] of [[{}, 'Handel', true], [{ freeSaturday: false }, 'Handel', false], [{}, 'Bäckerei', false]] as const) {
    await b.db.query(`update zt_orgs set settings = $2 where id = $1`, [b.orgId, JSON.stringify(before)]);
    await choose({ trade });
    expect(orgRules(await b.org()).freeSaturday, trade).toBe(after);
  }
});

it('a building company enters hours lost to the weather, unless it has said otherwise', async () => {
  const weather = async () => (await b.org()).settings.badWeather ?? null;
  await fresh({});
  expect(await choose({ trade: 'Bau' })).toEqual([200, ['Taggeld, mehr als 3 bis 9 Stunden', 'Taggeld, mehr als 9 Stunden']]);
  expect(await weather()).toBe(true);
  await choose({ trade: 'andere' });
  expect(await weather()).toBe(null);
  await fresh({ badWeather: false });
  await choose({ trade: 'Bau' });
  expect(await weather()).toBe(false);
});

it('a building company has a week of 39 hours, unless it has said otherwise', async () => {
  const week = async () => (({ normalWeeklyMinutes: n, overtimeThresholdWeeklyMinutes: o }) => [n, o])(orgRules(await b.org()));
  await fresh({ normalWeeklyMinutes: 2310 });
  await choose({ trade: 'Bau' });
  expect(await week()).toEqual([2340, 2340]);
  for (const own of [{ normalWeeklyMinutes: 2400 }, { normalWeeklyMinutes: 2310, overtimeThresholdWeeklyMinutes: 2400 }, { normalWeeklyMinutes: 2310, defaultDayHours: { 1: 480, 2: 480, 3: 480, 4: 480, 5: 390 } }]) {
    await fresh(own);
    await choose({ trade: 'Bau' });
    expect((await week())[0]).toBe(own.normalWeeklyMinutes);
  }
});

it('a building company mostly works away from home: that is the place offered first, unless the places are its own', async () => {
  const first = { list: ['site:Betrieb', 'remote', 'field'], standard: 'site:Betrieb', former: [] };
  const standard = async () => orgPlaces(await b.org()).standard;
  await fresh({ places: first });
  await choose({ trade: 'Bau' });
  expect(await standard()).toBe('field');
  await fresh({ places: { ...first, list: ['site:Bauhof', 'field'], standard: 'site:Bauhof' } });
  await choose({ trade: 'Bau' });
  expect(await standard()).toBe('site:Bauhof');
});

it('care: a week of 37 hours, and nights and Sundays that never count twice', async () => {
  await fresh({ normalWeeklyMinutes: 2310 });
  expect(await choose({ trade: 'Pflege' })).toEqual([200, ['Nacht 22 bis 6 Uhr', 'Sonntag und Feiertag 6 bis 22 Uhr']]);
  expect(orgRules(await b.org()).normalWeeklyMinutes).toBe(2220);
  // Saturday 20:00 to Sunday 23:00: eight hours of the first night, sixteen of the Sunday, one of the next night
  const day = { date: '2026-03-07', weekday: 6, holidayFactor: 0, workedMinutes: 1620, oncallMinutes: 0, nightMinutes: 0, locations: {}, entries: [{ type: 'work', location: 'field', startAt: '2026-03-07T19:00:00Z', endAt: '2026-03-08T22:00:00Z', breakMinutes: 0 }] } as unknown as Day;
  const counted = allowancesOf((await b.org()).settings).map((r) => countAllowance(r, [day], DEFAULT_PLACES).qty);
  expect(counted).toEqual([9, 16]);
  await fresh({ normalWeeklyMinutes: 2400 });
  await choose({ trade: 'Pflege' });
  expect(orgRules(await b.org()).normalWeeklyMinutes).toBe(2400);
});

it('a haulier gets 40 hours a week and the day allowance, if the amount is known', async () => {
  await fresh({ normalWeeklyMinutes: 2310, places: { list: ['site:Betrieb', 'remote', 'field'], standard: 'site:Betrieb', former: [] } });
  expect(await choose({ trade: 'Transport' })).toEqual([200, []]);
  expect(await state()).toMatchObject({ trade: 'Transport', allowances: [], from: 2400, full: 2400 });
  expect(orgPlaces(await b.org()).standard).toBe('field');
  expect(await choose({ trade: 'Transport', daily: 27.6 })).toEqual([200, ['Taggeld']]);
  expect(allowancesOf((await b.org()).settings)).toMatchObject([{ kind: 'place', place: 'field', unit: 'eur', amount: 27.6, minMinutes: 181, twelfths: true }]);
  // a company that has other places than these: one that means the road, or the office decides
  await fresh({ places: { list: ['site:Zentrale', 'site:Unterwegs'], standard: 'site:Zentrale', former: [] } });
  expect(await choose({ trade: 'Transport', daily: 27.6 })).toEqual([200, ['Taggeld']]);
  expect(allowancesOf((await b.org()).settings)[0].place).toBe('site:Unterwegs');
  await fresh({ places: { list: ['site:Zentrale', 'site:Halle 2'], standard: 'site:Zentrale', former: [] } });
  expect(await choose({ trade: 'Transport', daily: 27.6 })).toEqual([200, []]);
  await fresh({ places: { list: ['site:Montagehalle', 'site:Kundencenter Wien', 'site:Außenlager'], standard: 'site:Montagehalle', former: [] } });
  expect(await choose({ trade: 'Bau' })).toEqual([200, []]);
  await fresh({ places: { list: ['site:Werkstatt', 'site:Baustelle'], standard: 'site:Werkstatt', former: [] } });
  await choose({ trade: 'Bau' });
  expect(allowancesOf((await b.org()).settings).map((r) => r.place).filter((p) => p && p !== 'site:Baustelle')).toEqual([]);
  await fresh({});
  expect(await choose({ trade: 'Metall' })).toEqual([200, ['Zweite Schicht 14 bis 22 Uhr', 'Dritte Schicht und Nacht 22 bis 6 Uhr']]);
  await fresh({});
  expect(await choose({ trade: 'Tankstelle' })).toEqual([200, ['Nachtzulage 22 bis 6 Uhr']]);
  expect((await state()).full).toBe(2400);
  // an amount that belongs to another trade does nothing, and a week of their own stays
  await fresh({ normalWeeklyMinutes: 2340 });
  expect(await choose({ trade: 'Transport', night: 28.5 })).toEqual([200, []]);
  expect((await state()).full).toBe(2340);
  expect((await choose({ trade: 'Transport', daily: 0 }))[0]).toBe(400);
});

it('a farm works by a law of its own, with its peaks', async () => {
  await fresh({ normalWeeklyMinutes: 2310 });
  expect(await choose({ trade: 'Landwirtschaft' })).toEqual([200, []]);
  expect((await b.org()).settings).toMatchObject({ normalWeeklyMinutes: 2400, farm: { peaks: [] } });
  const save = async (farm: unknown) => (await b.call(org.PATCH, { method: 'PATCH', body: { rules: { farm } } })).status;
  const peaks = [{ from: '09-01', to: '10-15' }];
  expect([await save({ peaks }), await save({ peaks: [{ from: '09-31', to: '10-15' }] }), await save({ peaks: [{ from: '9-1', to: '10-15' }] })]).toEqual([200, 400, 400]);
  // choosing it again keeps them, another trade ends it
  await choose({ trade: 'Landwirtschaft' });
  expect(orgRules(await b.org()).farm).toEqual({ peaks });
  await choose({ trade: 'andere' });
  expect(orgRules(await b.org()).farm).toBeNull();
  // the settings page sends "no" for a company that has not chosen yet: the trade may still switch it on
  await fresh({ normalWeeklyMinutes: 2310 });
  await save(null);
  await choose({ trade: 'Landwirtschaft' });
  expect(orgRules(await b.org()).farm).toEqual({ peaks: [] });
});

it('a restaurant that is open on weekends plans its days, whatever the registration said', async () => {
  await fresh({ normalWeeklyMinutes: 2310 });
  expect(await choose({ trade: 'Gastgewerbe', weekend: true })).toEqual([200, []]);
  expect(orgRules(await b.org())).toMatchObject({ weekendWork: true, defaultByRoster: true });
  // closed on weekends: nothing changes, and what the company has set itself stays
  await fresh({ normalWeeklyMinutes: 2310 });
  await choose({ trade: 'Gastgewerbe', weekend: false });
  expect(orgRules(await b.org())).toMatchObject({ weekendWork: false, defaultByRoster: false });
  await fresh({ normalWeeklyMinutes: 2310, weekendWork: true, defaultByRoster: false });
  await choose({ trade: 'Pflege', weekend: true });
  expect(orgRules(await b.org())).toMatchObject({ weekendWork: true, defaultByRoster: false });
});
