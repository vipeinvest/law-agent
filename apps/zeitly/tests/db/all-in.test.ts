/** The yearly check of all-in salaries: who sees and enters the amounts, and which hours are held against them. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { DELETE, POST } from '@/app/api/admin/pay-terms/route';
import { GET as own } from '@/app/api/me/export/route';
import { allInYear } from '@/lib/all-in';
import { evaluateUserMonth } from '@/lib/period';

let b: Bench;
let boss: string;
let alma: string;
const TERMS = { from: '2026-09', pay: 5290, base: 4290, divider: 150 };
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-16T09:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Berta Boss', { recordsTime: false });
  alma = await b.addUser('employee', 'Alma Allin', { startDate: '2026-09-01', allIn: true });
  await b.addUser('employee', 'Otto Ohne', { startDate: '2026-09-01' });
  // two hours beyond eight, on the first ten working days of September
  for (const d of ['01', '02', '03', '04', '07', '08', '09', '10', '11', '14']) await b.entry(alma, `2026-09-${d}`, '08:00', '18:30', 30);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
const whole = async (year = 2026) => allInYear(b.db, await b.session(boss), year);
const list = async (year = 2026) => (await whole(year)).people;
const one = async (id: string, year = 2026) => (await list(year)).find((p) => p.userId === id);
const post = async (body: object) => (await b.call(POST, { body: { userId: alma, ...TERMS, ...body } })).status;

it('admins and payroll enter the salary, managers and the person do not', async () => {
  expect((await list()).map((p) => [p.name, p.since, p.missing[0], p.hours.ot50])).toEqual([['Alma Allin', '2026-09', '2026-09', 1200]]);
  for (const id of [await b.addUser('manager', 'Nina Lead'), alma]) {
    await b.as(id);
    expect([401, 403]).toContain(await post({}));
  }
  await b.as(await b.addUser('payroll', 'Lohn Büro'));
  expect(await post({})).toBe(200);
  for (const wrong of [{ base: 6000 }, { divider: 1 }, { from: '2026-13' }, { pay: 0 }]) expect(await post(wrong)).toBe(400);
  expect(await post({ userId: '00000000-0000-4000-8000-000000000000' })).toBe(404);
  const log = (await b.db.query<{ after: unknown }>(`select after from zt_audit_log where action = 'pay_terms.set'`)).rows;
  expect(log.map((r) => r.after)).toEqual([{ from: '2026-09' }]); // no amounts
});

it('counts the months with the contract, the running one included', async () => {
  const p = await one(alma);
  expect(p).toMatchObject({ missing: [], empty: ['2026-10'], room: 3000, worth: 858, over: false, outlook: 0 });
  expect(await one(alma, 2025)).toBeUndefined();
  // all of it is over a year later
  vi.setSystemTime(new Date('2027-01-08T09:00:00Z'));
  expect((await one(alma))!).toMatchObject({ over: true, room: 1000, worth: 858 });
  vi.setSystemTime(new Date('2026-11-16T09:00:00Z'));
});

it('months without any records are no room, and are named', async () => {
  const id = await b.addUser('employee', 'Sepp Später', { startDate: '2024-01-01', allIn: true, gleitzeit: true });
  await b.as(boss);
  expect(await post({ userId: id, from: '2024-01' })).toBe(200);
  expect(await one(id)).toMatchObject({ nothing: true });
  await b.entry(id, '2026-07-06', '08:00', '16:30', 30);
  await b.entry(id, '2026-09-07', '08:00', '16:30', 30);
  expect(await one(id)).toMatchObject({ nothing: false, since: '2026-07', empty: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-08', '2026-10'], room: 4000, missing: [], flex: true });
  expect(await one(id, 2025)).toMatchObject({ nothing: true, room: 0, worth: 0 });
  // locked without a last day: paid up to 7 September
  await b.db.query(`update zt_users set active = false where id = $1`, [id]);
  expect(await one(id)).toMatchObject({ room: 1233.33, over: true });
});

it('unpaid leave brings no salary', async () => {
  const id = await b.addUser('employee', 'Karin Karenz', { startDate: '2026-01-01', allIn: true });
  await b.entry(id, '2026-01-07', '08:00', '18:30', 30);
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-02-01','2026-12-31','unpaid','approved')`, [b.orgId, id]);
  await b.as(boss);
  expect(await post({ userId: id, from: '2026-01' })).toBe(200);
  expect(await one(id)).toMatchObject({ room: 1000, empty: [], over: true });
});

it('an approved month keeps its contract, whatever is changed afterwards', async () => {
  const add = async (name: string, was: boolean) => {
    const id = await b.addUser('employee', name, { startDate: '2026-09-01', endDate: '2026-09-30', allIn: was });
    for (const d of ['01', '02']) await b.entry(id, `2026-09-${d}`, '08:00', '18:30', 30);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, approved_at) values ($1,$2,2026,9,'approved',now())`, [b.orgId, id]);
    await evaluateUserMonth(b.db, await b.org(), await b.user(id), 2026, 9);
    await b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [id, JSON.stringify({ allIn: !was })]);
    return one(id);
  };
  expect(await add('Erna Eins', true)).toMatchObject({ hours: { ot50: 240 } });
  expect(await add('Zita Zwei', false)).toBeUndefined();
});

it('names who cannot be checked, and salaries that nobody needs any more', async () => {
  await b.addUser('employee', 'Rudi Rolle', { allIn: true, recordsTime: false });
  const id = await b.addUser('employee', 'Fritz Früher', { startDate: '2026-01-01', allIn: true });
  await b.as(boss);
  expect(await post({ userId: id })).toBe(200);
  await b.db.query(`update zt_users set employment = employment || '{"allIn":false}' where id = $1`, [id]);
  const w = await whole();
  expect(w.untimed).toEqual(['Rudi Rolle']);
  expect(w.former.map((p) => [p.name, p.terms.length])).toEqual([['Fritz Früher', 1]]);
});

it('time off and credit paid out are pointed out where overtime stands in the account, too', async () => {
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-10-05','2026-10-06','time_comp','approved')`, [b.orgId, alma]);
  expect(await one(alma)).toMatchObject({ settled: 960, worth: 858 });
  await b.db.query(`delete from zt_absences where user_id = $1`, [alma]);
});

/** A person with an all-in contract, days worked from 8 o'clock and a salary. */
const someone = async (name: string, employment: Record<string, unknown>, days: Record<string, number>, salary: object = {}) => {
  const id = await b.addUser('employee', name, { startDate: '2026-01-01', allIn: true, ...employment });
  for (const [date, hours] of Object.entries(days)) await b.entry(id, date, '08:00', `${8 + Math.floor(hours)}:30`, 30);
  await b.as(boss);
  expect((await b.call(POST, { body: { userId: id, ...TERMS, from: '2026-01', ...salary } })).status).toBe(200);
  return id;
};
const change = (id: string, employment: object) => b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [id, JSON.stringify(employment)]);
const unpaid = (id: string, from: string, to: string) => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,'unpaid','approved')`, [b.orgId, id, from, to]);
const approve = (id: string, month: number) => b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, approved_at) values ($1,$2,2026,$3,'approved',now())`, [b.orgId, id, month]);

it('overtime of a week that ends in an unpaid month is not lost', async () => {
  // 10 hours a week, 16 worked on Monday 29 and Tuesday 30 June; the week ends in July
  const id = await someone('Wanda Woche', { startDate: '2026-06-01', weeklyMinutes: 600, workDays: [1, 2] }, { '2026-06-29': 8, '2026-06-30': 8 }, { from: '2026-06', pay: 1100, base: 1072.5 });
  const worth = 214.5;
  await unpaid(id, '2026-07-01', '2026-12-31');
  expect(await one(id)).toMatchObject({ worth, room: 27.5, empty: [] });
  await change(id, { endDate: '2026-06-30' });
  expect(await one(id)).toMatchObject({ worth, room: 27.5, over: true });
});

it('somebody who is locked without a last day is paid up to the last record', async () => {
  const id = await someone('Lutz Locke', { startDate: '2026-06-01' }, { '2026-06-01': 12, '2026-06-02': 12 });
  await b.db.query(`update zt_users set active = false where id = $1`, [id]);
  expect(await one(id)).toMatchObject({ room: 66.67, over: true });
  expect((await one(id))!.worth).toBeGreaterThan(300);
});

it('a salary that an approved month needs stays, also after the month was opened again', async () => {
  const id = await someone('Greta Genehmigt', {}, { '2026-01-07': 10 });
  await approve(id, 1);
  await evaluateUserMonth(b.db, await b.org(), await b.user(id), 2026, 1);
  await change(id, { allIn: false });
  const former = async (y: number) => (await whole(y)).former.some((p) => p.userId === id);
  expect(await one(id)).toMatchObject({ room: 1000, worth: 85.8 });
  expect([await former(2025), await former(2026)]).toEqual([false, false]);
  await b.db.query(`update zt_periods set status = 'open', terms = jsonb_build_object('employment', snapshot->'employment', 'rules', snapshot->'rules'), snapshot = null where user_id = $1`, [id]);
  expect(await one(id)).toMatchObject({ room: 1000, worth: 85.8 });
  expect(await former(2026)).toBe(false);
  await b.db.query(`delete from zt_periods where user_id = $1`, [id]);
  expect(await former(2026)).toBe(true);
});

it('other hours in the contract need another salary', async () => {
  const id = await someone('Theo Teilzeit', { weeklyMinutes: 1200, earlier: [{ until: '2026-09-15', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: true }] }, { '2026-09-01': 12, '2026-09-02': 12, '2026-09-03': 10, '2026-10-05': 4, '2026-11-02': 4 });
  expect(await one(id)).toMatchObject({ changed: '2026-10', since: '2026-10', missing: ['2026-10', '2026-11', '2026-12'], parts: [{ part: 1 }, { from: '2026-09', part: 0.5 }] });
  expect(await post({ userId: id, from: '2026-10', pay: 2645, base: 2145 })).toBe(200);
  const p = (await one(id))!;
  expect(p).toMatchObject({ changed: null, missing: [], room: 1000 + 3 * 500 });
  expect(p.worth).toBeCloseTo((28.6 * (p.hours.ot50 * 1.5 + p.hours.ot100 * 2 + p.hours.extra * 1.25)) / 60, 2);
  expect(p.hours.ot50 + p.hours.ot100).toBe(600);
});

it('without time recording nothing is foreseen', async () => {
  const id = await someone('Nora Nimmer', {}, { '2026-01-07': 12, '2026-01-08': 12 });
  await approve(id, 1);
  await evaluateUserMonth(b.db, await b.org(), await b.user(id), 2026, 1);
  await change(id, { recordsTime: false });
  const p = await one(id);
  expect(p).toMatchObject({ over: true, outlook: 0, empty: [], until: '2026-01-08' });
  expect(p!.room).toBeLessThan(1000);
  expect((await whole()).untimed).not.toContain('Nora Nimmer');
  // the same without an approved month
  await b.db.query(`delete from zt_periods where user_id = $1`, [id]);
  expect(await one(id)).toMatchObject({ room: p!.room, worth: p!.worth, until: '2026-01-08' });
});

it('a salary counts for the last all-in contract of its month', async () => {
  const id = await someone('Mia Mitte', { startDate: '2026-06-01', weeklyMinutes: 1200, allIn: false, earlier: [{ until: '2026-06-14', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: true }] }, { '2026-06-02': 12 }, { from: '2026-06' });
  expect(await one(id)).toMatchObject({ missing: [], changed: null, last: { part: 1 }, parts: [{ part: 1 }, { from: '2026-07', part: 0.5 }] });
  const soon = await someone('Dana Dezember', { earlier: [{ until: '2026-11-30', weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false }] }, {});
  expect(await one(soon)).toMatchObject({ nothing: true, since: '2026-12' });
});

it('somebody locked later is paid for the whole year before, and time off in the next year is pointed out', async () => {
  const id = await someone('Jan Jahr', { startDate: '2025-12-01' }, { '2025-12-02': 12, '2025-12-03': 12, '2026-03-02': 8 }, { from: '2025-12' });
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-01-12','2026-01-12','time_comp','approved')`, [b.orgId, id]);
  await b.db.query(`update zt_users set active = false where id = $1`, [id]);
  expect((await whole(2025)).people.find((p) => p.userId === id)).toMatchObject({ room: 1000, settled: 480, until: null });
  expect(await one(id)).toMatchObject({ until: '2026-03-02' });
});

it('a salary that starts later does not price the overtime so far', async () => {
  const id = await someone('Sara Später', {}, { '2026-10-05': 10 }, { base: 3000, pay: 4000 });
  expect(await post({ userId: id, from: '2026-12', pay: 7000, base: 6000 })).toBe(200);
  expect(await one(id)).toMatchObject({ last: { from: '2026-01', base: 3000 } });
});

it('without time recording only those are named who were there in the year', async () => {
  const id = await b.addUser('employee', 'Otto Ohne', { allIn: true, recordsTime: false, startDate: '2026-09-01' });
  await b.as(boss);
  expect([(await whole(2025)).untimed.includes('Otto Ohne'), (await whole()).untimed.includes('Otto Ohne')]).toEqual([false, true]);
  await b.db.query(`update zt_users set deleted_at = now() where id = $1`, [id]);
});

it('time off after the change to a monthly settlement is pointed out, too', async () => {
  const id = await someone('Uli Umstellung', {}, { '2026-06-01': 12, '2026-06-02': 12 });
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-07-01','2026-07-01','time_comp','approved')`, [b.orgId, id]);
  await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ overtimeAccount: { from: '2026-07', overtime: 'pay', extra: 'time', surcharge: 'time', percent50: 50, percent100: 100 } })]);
  try {
    expect((await one(id))!.settled).toBe(480);
  } finally {
    await b.db.query(`update zt_orgs set settings = settings - 'overtimeAccount' where id = $1`, [b.orgId]);
  }
});

it('unpaid leave counts the same, entered at once or week by week', async () => {
  const days = { '2026-02-02': 8 };
  const at = await someone('Eins Stück', { startDate: '2026-02-01', endDate: '2026-02-28' }, days);
  await unpaid(at, '2026-02-03', '2026-02-28');
  const weekly = await someone('Wochen Weise', { startDate: '2026-02-01', endDate: '2026-02-28' }, days);
  for (const [f, t] of [['03', '06'], ['09', '13'], ['16', '20'], ['23', '27']]) await unpaid(weekly, `2026-02-${f}`, `2026-02-${t}`);
  // the last weekend is followed by a paid Monday, or would be
  expect([(await one(at))!.room, (await one(weekly))!.room]).toEqual([71.43, 107.14]);
  const all = await someone('Februar Frei', { startDate: '2026-02-01', endDate: '2026-02-28' }, {});
  await unpaid(all, '2026-02-01', '2026-02-27');
  expect(await one(all)).toMatchObject({ empty: [], nothing: true });
});

it('unpaid hours take their part of the day from the salary', async () => {
  const room = async (name: string, minutes?: number | null, day = '2026-02-04') => {
    const id = await someone(name, { startDate: '2026-02-01', endDate: '2026-02-28' }, { '2026-02-02': 8 });
    if (minutes !== undefined) await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, half_day, minutes, status) values ($1,$2,$4,$4,'unpaid',true,$3,'approved')`, [b.orgId, id, minutes, day]);
    return (await one(id))!.room;
  };
  const [none, half, hours] = [await room('Alle Tage'), await room('Halber Tag', null), await room('Zwei Stunden', 120)];
  expect(none - half).toBeGreaterThan(1);
  expect(none - hours).toBeCloseTo((none - half) / 2, 1);
  const saturday = await room('Samstag Frei', 120, '2026-02-07');
  expect(none - saturday).toBeCloseTo((none - half) / 2, 1);
});

it('extra hours for which the collective agreement has no surcharge count without one', async () => {
  const before = (await b.db.query<{ settings: object }>(`select settings from zt_orgs where id = $1`, [b.orgId])).rows[0].settings;
  await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ normalWeeklyMinutes: 2310, fullTimeWeeklyMinutes: 2400, overtimeThresholdWeeklyMinutes: 2400, differenceSurcharge: 'low' })]);
  try {
    const id = await someone('Dora Differenz', { weeklyMinutes: 2310 }, { '2026-03-02': 8, '2026-03-03': 8, '2026-03-04': 8, '2026-03-05': 8, '2026-03-06': 8 });
    expect(await one(id)).toMatchObject({ hours: { ot50: 0, extra: 0, plain: 90 }, worth: 42.9, last: { part: 1 } });
  } finally {
    await b.db.query(`update zt_orgs set settings = $2::jsonb where id = $1`, [b.orgId, JSON.stringify(before)]);
  }
});

it('a contract that ended, somebody who came back, and the time before all-in', async () => {
  const id = await someone('Edi Ende', { allIn: false, earlier: [{ until: '2026-11-10', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: true }] }, { '2026-11-02': 9 });
  expect(await one(id)).toMatchObject({ over: true });
  const back = await someone('Rita Retour', { startDate: '2026-03-01' }, { '2026-03-02': 12 });
  await approve(back, 3);
  await evaluateUserMonth(b.db, await b.org(), await b.user(back), 2026, 3);
  const march = (await one(back))!.hours;
  await change(back, { startDate: '2026-09-01' });
  expect(await one(back)).toMatchObject({ hours: march, empty: ['2026-09', '2026-10'] });
  const soon = await someone('Bela Bald', { earlier: [{ until: '2026-11-30', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false }] }, { '2026-10-05': 10 });
  expect(await one(soon)).toMatchObject({ nothing: true });
  const office = await b.addUser('payroll', 'Paula Lohn', { allIn: true });
  expect((await whole()).untimed).toContain('Paula Lohn');
  await b.db.query(`update zt_users set deleted_at = now() where id = $1`, [office]);
});

it('hours that are paid to this person all the same are not in the salary', async () => {
  await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ overtimeAccount: { from: '2026-01', overtime: 'pay', extra: 'time', surcharge: 'time', percent50: 50, percent100: 100 } })]);
  expect((await one(alma))!.worth).toBe(858);
  await b.db.query(`update zt_users set employment = employment || '{"overtimeRule":"pay"}' where id = $1`, [alma]);
  expect((await one(alma))!.worth).toBe(0);
  await b.db.query(`update zt_users set employment = employment - 'overtimeRule' where id = $1`, [alma]);
});

it('a contract that becomes all-in later counts from that day', async () => {
  await b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [alma, JSON.stringify({ earlier: [{ until: '2026-11-15', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false }] })]);
  expect(await one(alma)).toMatchObject({ nothing: true });
  await b.entry(alma, '2026-11-16', '08:00', '09:00', 0);
  expect(await one(alma)).toMatchObject({ since: '2026-11', room: 1500, worth: 0 });
  await b.db.query(`update zt_users set employment = employment - 'earlier' where id = $1`, [alma]);
});

it('the person finds the amounts in the own data, and an entry can be taken out', async () => {
  await b.as(alma);
  const r = await b.call(own, { method: 'GET', url: '/api/me/export?format=json' });
  expect((r.body as { all_in_salary: unknown }).all_in_salary).toEqual([TERMS]);
  await b.as(boss);
  expect((await b.call(DELETE, { method: 'DELETE', body: { userId: alma, from: '2026-09' } })).status).toBe(200);
  expect((await one(alma))!.terms).toEqual([]);
});
