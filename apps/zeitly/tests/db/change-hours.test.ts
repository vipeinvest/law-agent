/** New hours for several people at once: the time before keeps its contract, and nobody is changed who needs a closer look. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as api from '@/app/api/admin/hours/route';
import { contractOn, vacationFor, weekKey } from '@/domain/contract';
import { addDays, toISODate, weekStart } from '@/domain/time';
import type { Employment } from '@/domain/types';
import { getSession } from '@/lib/auth';
import { weekGroups } from '@/lib/change-hours';
import * as mail from '@/lib/mail';
import { userEmployment } from '@/lib/org';

let b: Bench;
let owner: string, admin: string, anna: string, bert: string, cem: string, tina: string;
const TODAY = toISODate(new Date(), 'Europe/Vienna');
const NEXT = `${addDays(`${TODAY.slice(0, 7)}-01`, 32).slice(0, 7)}-01`;
const FULL = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], dailyPattern: undefined, targetMode: undefined, gleitzeit: false, allIn: false, vacationDaysPerYear: 25, startDate: '2025-01-01', trackingStart: '2025-01-01', earlier: undefined, endDate: undefined, recordsTime: true };
const WEEK = weekKey(FULL);
const FRIDAY = { 1: 510, 2: 510, 3: 510, 4: 510, 5: 270 };
const set = (id: string, more: object = {}) => b.db.query(`update zt_users set employment = $2 where id = $1`, [id, JSON.stringify({ recordMode: 'full', openingBalanceMinutes: 0, ...FULL, ...more })]);
const emp = async (id: string): Promise<Employment> => userEmployment(await b.user(id));
const change = async (who: string, more: Record<string, unknown> = {}) => {
  await b.as(who);
  return b.call(api.POST, { body: { from: NEXT, week: WEEK, ids: [anna, bert], weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], dayHours: FRIDAY, tell: false, ...more } });
};
const groups = async (from = NEXT) => {
  await b.as(admin);
  return weekGroups(b.db, (await getSession())!, from);
};

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
  admin = await b.addUser('admin', 'Adam Admin');
  anna = await b.addUser('employee', 'Anna Arm');
  bert = await b.addUser('employee', 'Bert Bein');
  cem = await b.addUser('employee', 'Cem Can');
  tina = await b.addUser('employee', 'Tina Teilzeit');
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.db.query(`delete from zt_periods`);
  await b.db.query(`update zt_users set lang = null`);
  for (const id of [anna, bert, cem]) await set(id);
  await set(owner, { recordsTime: false });
  await set(admin, { recordsTime: false });
  await set(tina, { weeklyMinutes: 1200, workDays: [1, 2, 3] });
});

describe('hours of several people', () => {
  it('change from a day on; the time before and what is agreed besides stay', async () => {
    await set(bert, { gleitzeit: true, allIn: true });
    const before = mail.getLastMails().length;
    expect((await change(admin)).body).toEqual({ changed: 2, notTold: [] });
    expect(mail.getLastMails()).toHaveLength(before);
    for (const id of [anna, bert]) {
      const e = await emp(id);
      expect(contractOn(e, addDays(NEXT, -1))).toMatchObject({ weeklyMinutes: 2400, vacationDaysPerYear: 25 });
      expect(contractOn(e, addDays(NEXT, -1)).dailyPattern).toBeUndefined();
      expect(contractOn(e, NEXT)).toMatchObject({ weeklyMinutes: 2310, dailyPattern: FRIDAY, vacationDaysPerYear: 25, gleitzeit: id === bert, allIn: id === bert, startDate: '2025-01-01' });
    }
    expect((await emp(cem)).weeklyMinutes).toBe(2400);
    const { rows } = await b.db.query<{ entity_id: string }>(`select entity_id from zt_audit_log where action = 'user.update' order by id desc limit 2`);
    expect(rows.map((r) => r.entity_id).sort()).toEqual([anna, bert].sort());
    // once more from the same day: the entry is corrected, not doubled
    expect((await change(admin, { week: weekKey(await emp(anna)), weeklyMinutes: 2280, dayHours: null })).status).toBe(200);
    expect((await emp(anna)).earlier).toHaveLength(1);
    expect(contractOn(await emp(anna), NEXT).weeklyMinutes).toBe(2280);
  });

  it('four days a week leave as many weeks of vacation, and everybody is told in their language', async () => {
    await set(bert, { vacationDaysPerYear: 30 });
    await b.db.query(`update zt_users set lang = 'en' where id = $1`, [bert]);
    await change(owner, { workDays: [4, 3, 2, 1], dayHours: null, tell: true });
    expect([(await emp(anna)).vacationDaysPerYear, (await emp(bert)).vacationDaysPerYear]).toEqual([20, 24]);
    expect((await emp(anna)).workDays).toEqual([1, 2, 3, 4]);
    const [toBert, toAnna] = mail.getLastMails();
    expect(toAnna.to).toBe((await b.user(anna)).email);
    expect(toAnna.text).toMatch(/gilt für dich eine neue Arbeitszeit:\nMo {2}9:38 h\nDi {2}9:38 h\nMi {2}9:38 h\nDo {2}9:38 h\nWochenstunden: 38:30 h\nUrlaub im Jahr ab 1\.1\.20\d\d: 20 Arbeitstage/);
    expect(toBert.subject).toMatch(/^Your new working hours – /);
    expect(toBert.text).toContain('Deutsch:');
    expect([vacationFor(25, 5, 3), vacationFor(25, 5, 5), vacationFor(26, 5, 4), vacationFor(20, 4, 5)]).toEqual([15, 25, 21, 25]);
  });

  it('every other Friday off: two weeks in turn, with the vacation that belongs to four and a half days', async () => {
    const weeks = { since: '2024-01-01', first: { 1: 540, 2: 540, 3: 540, 4: 540, 5: 360 }, second: { 1: 540, 2: 540, 3: 540, 4: 540 } };
    const turn = { weeklyMinutes: 2340, workDays: [1, 2, 3, 4, 5], dayHours: null, weeks };
    // the numbers have to be those of the two weeks
    for (const wrong of [{ weeklyMinutes: 2400 }, { workDays: [1, 2, 3, 4] }, { weeks: { ...weeks, second: {} } }, { weeks: { ...weeks, since: '2024-01-02' } }, { dayHours: FRIDAY }]) expect((await change(admin, { ...turn, ...wrong })).status).toBe(400);
    expect((await change(admin, { ...turn, tell: true })).body.changed).toBe(2);
    const e = await emp(anna);
    expect([e.weeks, e.vacationDaysPerYear, e.dailyPattern]).toEqual([weeks, 22.5, undefined]);
    const monday = addDays(weekStart(NEXT), 7);
    expect([0, 7, 14].map((n) => contractOn(e, addDays(monday, n)).weeklyMinutes).sort()).toEqual(contractOn(e, monday).weeklyMinutes === 2520 ? [2160, 2520, 2520] : [2160, 2160, 2520]);
    const text = mail.getLastMails()[0].text;
    expect(text).toMatch(/Woche ab \d+\.\d+\.20\d\d: Mo 9:00 h, Di 9:00 h, Mi 9:00 h, Do 9:00 h, Fr 6:00 h\n/);
    expect(text).toMatch(/Woche ab \d+\.\d+\.20\d\d: Mo 9:00 h, Di 9:00 h, Mi 9:00 h, Do 9:00 h\n/);
    expect(text).toContain('Danach geht es immer abwechselnd so weiter.\nWochenstunden: 39:00 h im Schnitt\nUrlaub im Jahr ab');
    const group = (await groups()).find((g) => g.weeks)!;
    expect([group.text, group.people.length]).toEqual(['39:00 h im Schnitt, abwechselnd Mo–Do 9:00, Fr 6:00 und Mo–Do 9:00', 2]);
    // the turn can be moved by a week, and it ends with the next change
    expect((await change(admin, { ...turn, week: group.week })).body.error).toBe('Die neue Arbeitszeit ist gleich wie die bisherige.');
    expect((await change(admin, { ...turn, week: group.week, weeks: { ...weeks, since: '2024-01-08' } })).status).toBe(200);
    expect((await change(admin, { week: weekKey(await emp(anna)) })).status).toBe(200);
    expect([(await emp(anna)).weeks, (await emp(anna)).vacationDaysPerYear]).toEqual([undefined, 25]);
  });

  it('hours averaged over the season for several people, in their contract and in the mail', async () => {
    const same = { weeklyMinutes: 2400, dayHours: null };
    await b.db.query(`update zt_users set lang = 'ro' where id = $1`, [bert]);
    expect((await change(admin, { ...same, averaging: 2700, tell: true })).body).toEqual({ changed: 2, notTold: [] });
    expect(contractOn(await emp(anna), NEXT).averagingWeekMinutes).toBe(2700);
    expect(contractOn(await emp(anna), addDays(NEXT, -1)).averagingWeekMinutes).toBeUndefined();
    const texts = mail.getLastMails().slice(0, 2).map((m) => m.text).join();
    expect(texts).toContain('Wochen bis 45:00 h sind normal');
    expect(texts).toContain('Săptămânile până la 45:00 h sunt normale');
    const group = (await groups()).find((g) => g.people.some((p) => p.id === anna))!;
    expect([group.averaging, group.text]).toEqual([2700, '40:00 h, Mo–Fr, Durchrechnung bis 45:00 h']);
    // other hours leave it as it is, and it can end again
    expect((await change(admin, { week: group.week })).status).toBe(200);
    expect(contractOn(await emp(anna), NEXT)).toMatchObject({ weeklyMinutes: 2310, averagingWeekMinutes: 2700 });
    expect((await change(admin, { week: weekKey(await emp(anna)), averaging: null })).status).toBe(200);
    expect(contractOn(await emp(anna), NEXT).averagingWeekMinutes).toBeUndefined();
    expect((await change(admin, { ...same, averaging: 3060 })).status).toBe(400);
  });

  it('flexitime has its own period and is not averaged', async () => {
    await set(bert, { gleitzeit: true });
    const r = await change(admin, { weeklyMinutes: 2400, dayHours: null, averaging: 2700 });
    expect([r.status, (r.body as { error: string }).error]).toEqual([409, 'Bert Bein: hat Gleitzeit oder Arbeitsbereitschaft, dazu passt keine Durchrechnung. Bitte ohne diese Person ändern.']);
    expect((await emp(anna)).averagingWeekMinutes).toBeUndefined();
    const people = (await groups()).find((g) => g.week === WEEK)!.people;
    expect(people.map((p) => [p.name, p.ownLimits])).toEqual([['Anna Arm', false], ['Bert Bein', true], ['Cem Can', false]]);
  });

  it('all of them or nobody, and nothing that somebody else changed meanwhile', async () => {
    await set(bert, { earlier: [{ ...FULL, until: addDays(NEXT, 40) }], weeklyMinutes: 1200 });
    const r = await change(admin);
    expect([r.status, r.body.error]).toEqual([409, expect.stringMatching(/^Bert Bein: hat schon einen anderen Vertrag ab /)]);
    expect((await emp(anna)).earlier).toBeUndefined();
    await set(bert, { weeklyMinutes: 1800 });
    expect((await change(admin)).body.error).toMatch(/^Der Vertrag von Bert Bein wurde inzwischen geändert/);
    await set(bert);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,$3,$4,'submitted')`, [b.orgId, bert, Number(NEXT.slice(0, 4)), Number(NEXT.slice(5, 7))]);
    expect((await change(admin)).status).toBe(409);
    expect((await change(admin, { ids: [anna] })).status).toBe(200);
  });

  it('refuses what makes no sense', async () => {
    expect((await change(admin, { dayHours: { ...FRIDAY, 5: 300 } })).body.error).toBe('Die Stunden der Tage ergeben zusammen nicht die Wochenstunden.');
    expect((await change(admin, { weeklyMinutes: 2400, dayHours: null })).status).toBe(400);
    expect((await change(admin, { from: addDays(`${TODAY.slice(0, 7)}-01`, -1) })).status).toBe(400);
    expect((await change(admin, { ids: [anna, crypto.randomUUID()] })).status).toBe(404);
    expect((await change(anna)).status).toBe(401);
    await set(owner);
    expect((await change(admin, { ids: [owner] })).status).toBe(409);
    expect((await change(owner, { ids: [owner] })).status).toBe(200);
  });

  it('groups people by the week they work, and offers the usual days of the company', async () => {
    await set(cem, { endDate: addDays(NEXT, -1) });
    await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ defaultDayHours: { 1: 540, 2: 540, 3: 540, 4: 540, 5: 240 } })]);
    const list = await groups();
    expect(list.map((g) => [g.text, g.people.map((p) => p.name)])).toEqual([['40:00 h, Mo–Fr', ['Anna Arm', 'Bert Bein']], ['20:00 h, Mo–Mi', ['Tina Teilzeit']]]);
    expect(list[0].usual).toEqual({ 1: 540, 2: 540, 3: 540, 4: 540, 5: 240 });
    expect(list[1].usual).toBeNull();
    expect((await groups(TODAY))[0].people.map((p) => p.name)).toContain('Cem Can');
  });
});
