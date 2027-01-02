/** Allowances that follow from the records: counted each month, entered with one tap, never twice. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as api from '@/app/api/admin/pay-items/route';
import * as departments from '@/app/api/admin/departments/route';
import * as users from '@/app/api/admin/users/route';
import type { Allowance } from '@/domain/allowances';
import { daysWithoutTimes, suggestionsOf } from '@/lib/allowances';
import { departmentOn, surchargeOf } from '@/lib/departments';
import { payrollMonth } from '@/lib/export/common';
import { openPay } from '@/lib/open-pay';
import { payItems } from '@/lib/pay-items';
import { savePlaces } from '@/lib/places';

let b: Bench;
let boss: string, nina: string, lena: string, anna: string, bert: string, dep: string;
const FIELD: Allowance = { id: '11111111-1111-4111-8111-111111111111', from: '2026-01', label: 'Außendienst', code: '4200', kind: 'place', place: 'field', minMinutes: 0, days: 'all', unit: 'eur', amount: 12.5, departmentId: null };
const WORK: Allowance = { ...FIELD, id: '22222222-2222-4222-8222-222222222222', label: 'Essensgeld', code: '', kind: 'work', place: null, unit: 'st', amount: null };

beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('admin', 'Bernd Boss', { recordsTime: false });
  nina = await b.addUser('manager', 'Nina Lead', { recordsTime: false });
  lena = await b.addUser('payroll', 'Lena Lohn');
  anna = await b.addUser('employee', 'Anna Arm', { startDate: '2026-01-01' }, nina);
  bert = await b.addUser('employee', 'Bert Bein', { startDate: '2026-01-01' }, nina);
  dep = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1, 'Montage') returning id`, [b.orgId])).rows[0].id;
  await b.db.query(`update zt_users set department_id = $2 where id = $1`, [bert, dep]);
});
afterAll(() => b.close());
beforeEach(async () => {
  for (const t of ['zt_pay_items', 'zt_time_entries', 'zt_periods', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await b.db.query(`update zt_orgs set settings = settings - 'allowances' - 'places' where id = $1`, [b.orgId]);
  await b.db.query(`update zt_users set department_id = case when id = $1 then $2::uuid end`, [bert, dep]);
  await b.db.query(`update zt_users set department_since = null, department_history = '[]'::jsonb, created_at = '2026-01-01'`);
  await b.as(boss);
  for (const d of ['02', '03', '04']) await b.db.query(`update zt_time_entries set location = 'field' where id = $1`, [await b.entry(anna, `2026-03-${d}`, '08:00', '13:00')]);
  await b.entry(bert, '2026-03-02', '08:00', '13:00');
});

const save = (rules: Allowance[], known: Allowance[] = []) => b.call(api.PATCH, { method: 'PATCH', body: { known, rules } });
const open = async (month = 3, who = boss) => {
  const s = await b.session(who);
  return suggestionsOf(b.db, s.org, await payrollMonth(b.db, s, 2026, month), await payItems(b.db, s, 2026, month));
};
const brief = async (month = 3) => (await open(month)).map((x) => `${x.name} ${x.label} ${x.qty} ${x.unit}, ${x.days} da ${x.there}`);
const take = async (list?: Array<{ rule: string; userId: string; qty: number }>) => b.call(api.POST, { body: { action: 'take', year: 2026, month: 3, picks: (list ?? (await open())).map(({ rule, userId, qty }) => ({ rule, userId, qty })) } });
const items = async () => (await payItems(b.db, await b.session(boss), 2026, 3)).map((i) => `${i.name} ${i.code} ${i.label} ${i.qty} ${i.unit}`).sort();

it('counts for everybody, is entered once, and later says only the difference', async () => {
  expect((await save([FIELD, WORK])).status).toBe(200);
  expect(await brief()).toEqual(['Anna Arm Außendienst 37.5 eur, 3 da null', 'Anna Arm Essensgeld 3 st, 3 da null', 'Bert Bein Essensgeld 1 st, 1 da null']);
  const list = await open();
  expect((await take(list)).body).toEqual({ count: 3 });
  expect(await items()).toEqual(['Anna Arm  Essensgeld 3 st', 'Anna Arm 4200 Außendienst 37.5 eur', 'Bert Bein  Essensgeld 1 st']);
  expect(await open()).toEqual([]);
  expect((await take(list)).status).toBe(409); // once more from another window
  expect(await items()).toHaveLength(3);
  // corrected afterwards: one day at the office, and one more for the other
  await b.db.query(`update zt_time_entries set location = 'office' where user_id = $1 and date = '2026-03-04'`, [anna]);
  await b.entry(bert, '2026-03-05', '08:00', '13:00');
  expect(await brief()).toEqual(['Anna Arm Außendienst -12.5 eur, 2 da 37,50 €', 'Bert Bein Essensgeld 1 st, 2 da 1 Stück']);
  await take();
  expect(await open()).toEqual([]);
  const { rows } = await b.db.query<{ after: Record<string, unknown> }>(`select after from zt_audit_log where action = 'pay_item.create' and after->>'qty' = '37.5'`);
  expect(rows[0].after).toMatchObject({ label: 'Außendienst', qty: 37.5, counted: true });
});

it('a free contract gets nothing out of a collective agreement, and costs no surcharge', async () => {
  await save([FIELD, WORK]);
  await b.db.query(`update zt_users set employment = employment || '{"freelance":true}' where id = $1`, [anna]);
  try {
    expect(await brief()).toEqual(['Bert Bein Essensgeld 1 st, 1 da null']);
    expect(daysWithoutTimes(await b.org(), await payrollMonth(b.db, await b.session(boss), 2026, 3))).toEqual([]);
    const org = { ...(await b.org()), settings: { allowances: [{ ...WORK, kind: 'hours', window: { start: '18:00', end: '22:00' }, unit: 'h', percent: 50 }] } } as never;
    const piece = { date: '2026-03-02', location: 'office', breakMinutes: 0, startAt: '2026-03-02T17:00:00Z', endAt: '2026-03-02T19:00:00Z' } as never;
    const extra = surchargeOf(org, [2026]);
    expect([extra(await b.user(anna), piece), extra(await b.user(bert), piece)]).toEqual([0, 60]);
  } finally {
    await b.db.query(`update zt_users set employment = employment - 'freelance' where id = $1`, [anna]);
  }
});

it('enters only what the records still say', async () => {
  await save([FIELD]);
  const list = await open();
  await b.db.query(`delete from zt_time_entries where date = '2026-03-03'`);
  const r = await take(list);
  expect([r.status, r.body.error]).toEqual([409, 'Zeiten oder Einträge haben sich inzwischen geändert. Bitte die Vorschläge noch einmal ansehen.']);
  expect((await take([{ ...list[0], qty: 5000 }])).status).toBe(409);
  expect(await items()).toEqual([]);
});

it('two at the same moment enter it once', async () => {
  await save([FIELD]);
  const list = await open();
  expect((await Promise.all([take(list), take(list)])).map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await items()).toHaveLength(1);
});

it('only for a department, and says whether the month is approved', async () => {
  await save([{ ...WORK, departmentId: dep }]);
  expect((await open()).map((x) => [x.name, x.open])).toEqual([['Bert Bein', true]]);
  await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,3,'submitted')`, [b.orgId, bert]);
  expect((await open())[0].open).toBe(true);
  expect((await save([{ ...WORK, departmentId: anna }], [{ ...WORK, departmentId: dep }])).status).toBe(400);
});

it('admins set the rules, one after the other, and nobody else', async () => {
  for (const who of [nina, lena, anna]) {
    await b.as(who);
    expect((await save([FIELD])).status).toBe(401);
    expect((await take([{ rule: FIELD.id, userId: anna, qty: 37.5 }])).status).toBe(401);
  }
  await b.as(boss);
  await save([FIELD]);
  expect((await save([WORK])).status).toBe(409); // somebody else has added one meanwhile
  expect((await save([FIELD, { ...WORK, label: 'außendienst', unit: 'eur', amount: 1 }], [FIELD])).body.error).toContain('gibt es schon');
  expect((await save([{ ...FIELD, amount: 15 }], [FIELD])).status).toBe(200);
  expect((await save([], [{ ...FIELD, amount: 15 }])).body).toEqual({ rules: [] });
  expect(await open()).toEqual([]);
  const { rows } = await b.db.query(`select 1 from zt_audit_log where action = 'org.allowances'`);
  expect(rows).toHaveLength(3);
});

const approve = (id: string, month = 3) => b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,$3,'exported')`, [b.orgId, id, month]);
const type = (qty: number, label = 'Außendienst') => b.call(api.POST, { body: { action: 'add', year: 2026, month: 3, userIds: [anna], label, code: '', qty, unit: 'eur' } });

it('with another name, unit or amount it is not counted twice, and earlier months keep theirs', async () => {
  await save([FIELD]);
  await approve(anna);
  expect((await open())[0].sure).toBe(true);
  await take();
  const renamed = { ...FIELD, label: 'Außendienstzulage' };
  await save([renamed], [FIELD]);
  expect(await open()).toEqual([]);
  const inDays = { ...renamed, unit: 'd' as const, amount: null };
  await save([inDays], [renamed]);
  expect((await open()).map((x) => [x.qty, x.there, x.sure])).toEqual([[3, '37,50 €', false]]);
  await b.db.query(`update zt_time_entries set date = date + 30 where user_id = $1 and date > '2026-03-02'`, [anna]);
  await b.db.query(`delete from zt_pay_items`);
  await b.db.query(`delete from zt_periods`);
  const dearer = { ...FIELD, from: '2026-04', amount: 15 };
  expect((await save([FIELD, dearer], [inDays])).status).toBe(200);
  expect([await brief(3), await brief(4)]).toEqual([['Anna Arm Außendienst 12.5 eur, 1 da null'], ['Anna Arm Außendienst 30 eur, 2 da null']]);
});

it('what was typed by hand stays as it was meant', async () => {
  await save([FIELD]);
  await type(37.5);
  expect(await open()).toEqual([]);
  await b.entry(anna, '2026-03-05', '08:00', '13:00').then((id) => b.db.query(`update zt_time_entries set location = 'field' where id = $1`, [id]));
  await take();
  expect(await items()).toEqual(['Anna Arm  Außendienst 37.5 eur', 'Anna Arm 4200 Außendienst 12.5 eur']);
  await b.db.query(`delete from zt_pay_items`);
  await take();
  await type(-12.5); // one day is not due
  expect(await open()).toEqual([]);
  await type(20); // and something extra
  expect(await open()).toEqual([]);
});

it('copying the month before leaves out what is counted', async () => {
  await save([FIELD]);
  await take();
  await type(100, 'Fixum');
  expect((await b.call(api.POST, { body: { action: 'copy', year: 2026, month: 4 } })).body).toEqual({ count: 1, left: 0, counted: 1 });
  expect((await payItems(b.db, await b.session(boss), 2026, 4)).map((i) => i.label)).toEqual(['Fixum']);
});

it('follows the days on which people were in the department', async () => {
  await b.as(boss);
  const move = async (id: string, departmentId: string | null) => expect((await b.call(users.PATCH, { method: 'PATCH', body: { id, departmentId } })).status).toBe(200);
  const on = async (id: string, date: string) => departmentOn(await b.user(id), date);
  await save([{ ...WORK, departmentId: dep }]);
  await approve(bert);
  const other = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1, 'Büro') returning id`, [b.orgId])).rows[0].id;
  // whoever had none before was probably just not assigned yet
  await move(anna, other);
  expect(await on(anna, '2026-03-02')).toBe(other);
  await b.db.query(`update zt_users set department_since = '2026-02-01' where id = $1`, [anna]);
  await move(anna, dep);
  await move(bert, null);
  expect([await on(anna, '2026-03-02'), await on(anna, '2999-01-01'), await on(bert, '2026-03-02'), await on(bert, '2999-01-01')]).toEqual([other, dep, dep, null]);
  expect((await open()).map((x) => [x.name, x.qty, !!x.moved, x.sure])).toEqual([['Bert Bein', 1, true, false]]);
  // a slip on the same day leaves nothing behind
  await move(anna, null);
  expect((await b.user(anna)).department_history).toHaveLength(1);
});

it('a department with an allowance is not deleted without a word, and one that is gone blocks nothing', async () => {
  await b.as(boss);
  const rule = { ...WORK, departmentId: dep };
  await save([rule]);
  const remove = () => b.call(departments.DELETE, { method: 'DELETE', body: { id: dep } });
  const r = await remove();
  expect([r.status, r.body.error]).toEqual([409, expect.stringContaining('„Essensgeld“')]);
  const later = { ...WORK, from: '2026-04' };
  await save([rule, later], [rule]);
  expect((await remove()).status).toBeLessThan(300);
  expect((await save([rule, later, FIELD], [rule, later])).status).toBe(200);
  dep = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1, 'Montage') returning id`, [b.orgId])).rows[0].id;
});

it('goes along when its place gets another name', async () => {
  const s = await b.session(boss);
  const actor = { id: boss, email: null, ip: null };
  const places = (list: string[], known: string[], renamed: Array<{ from: string; to: string }> = []) => savePlaces(b.db, s, actor, { list, known, renamed, standard: 'office' } as never);
  const known = ['office', 'remote', 'field'];
  await places(['office', 'site:Werk Nord'], known);
  await save([{ ...FIELD, place: 'site:Werk Nord' }]);
  await places(['office', 'site:Halle 1'], ['office', 'site:Werk Nord'], [{ from: 'site:Werk Nord', to: 'site:Halle 1' }]);
  expect((await b.org()).settings).toMatchObject({ allowances: [{ place: 'site:Halle 1' }] });
});

it('hours between two times, on Saturdays only, are stored and offered in hours', async () => {
  await b.entry(bert, '2026-03-07', '09:00', '16:30');
  await b.entry(bert, '2026-03-09', '09:00', '16:30');
  const saturday: Allowance = { ...WORK, label: 'Samstag ab 13 Uhr', kind: 'hours', window: { start: '13:00', end: '18:00' }, days: 'saturday', unit: 'h' };
  expect((await save([{ ...saturday, window: null }])).status).toBe(400);
  expect((await save([{ ...saturday, window: { start: '13:00', end: '13:00' } }])).status).toBe(400);
  expect((await save([saturday])).status).toBe(200);
  expect(await brief()).toEqual(['Bert Bein Samstag ab 13 Uhr 3.5 h, 1 da null']);
  // changed from what was read back, as the page does it
  const known = (await b.session(boss)).org.settings.allowances as Allowance[];
  expect((await save([{ ...saturday, window: { start: '14:00', end: '18:00' } }], known)).status).toBe(200);
  expect(await brief()).toEqual(['Bert Bein Samstag ab 13 Uhr 2.5 h, 1 da null']);
});

it('a night across the edge of the month is counted once, in the month in which it began', async () => {
  await b.db.query(`update zt_time_entries set end_at = '2026-04-01T00:00:00+02:00' where id = $1`, [await b.entry(anna, '2026-03-31', '18:00', '23:00')]);
  await b.entry(anna, '2026-04-01', '00:00', '05:00');
  const night: Allowance = { ...WORK, label: 'Nachtzulage', kind: 'night', unit: 'eur', amount: 10 };
  const shop: Allowance = { ...FIELD, label: 'Ab 22 Uhr', kind: 'hours', place: null, window: { start: '22:00', end: '06:00' }, unit: 'h', amount: null };
  expect((await save([night, shop])).status).toBe(200);
  expect((await brief(3)).filter((x) => x.startsWith('Anna'))).toEqual(['Anna Arm Nachtzulage 10 eur, 1 da null', 'Anna Arm Ab 22 Uhr 7 h, 1 da null']);
  expect((await brief(4)).filter((x) => x.startsWith('Anna'))).toEqual([]);
});

it('says what is not entered yet, to whoever may see it', async () => {
  const left = async (who: string) => {
    const s = await b.session(who);
    return (await openPay(b.db, s, await payrollMonth(b.db, s, 2026, 3))).map((x) => `${x.at}: ${x.text}`);
  };
  expect(await left(boss)).toEqual([]);
  expect((await save([FIELD])).status).toBe(200);
  expect(await left(boss)).toEqual(['zulagen: 1 Zulage aus den Zeiten']);
  expect(await left(nina)).toEqual([]);
  await b.db.query(`insert into zt_expenses (org_id, user_id, date, kind, purpose, amount) values ($1,$2,'2026-03-05','other','Parken',12), ($1,$3,'2026-03-06','other','Parken',5)`, [b.orgId, anna, bert]);
  expect(await left(boss)).toEqual(['zulagen: 1 Zulage aus den Zeiten', 'auslagen: Auslagen von 2 Personen']);
  await b.db.query(`delete from zt_expenses`);
});

it('the day allowance of a driver: also for the night before the first, and not on days of a journey', async () => {
  const DAILY: Allowance = { ...FIELD, id: '44444444-4444-4444-8444-444444444444', label: 'Taggeld', amount: 12, minMinutes: 181, twelfths: true };
  expect((await save([DAILY])).status).toBe(200);
  const tour = async (from: string, to: string) => b.db.query(`update zt_time_entries set location = 'field', start_at = $2, end_at = $3 where id = $1`, [await b.entry(bert, from.slice(0, 10), '00:00', '01:00'), from, to]);
  // ten in the evening until three, over the edge of the month
  await tour('2026-02-28T21:00:00Z', '2026-03-01T02:00:00Z');
  // Anna: three days from eight to one
  expect(await brief()).toEqual(['Anna Arm Taggeld 15 eur, 3 da null', 'Bert Bein Taggeld 3 eur, 1 da null']);
  expect(await brief(2)).toEqual(['Bert Bein Taggeld 2 eur, 1 da null']);
  // what the person entered as a journey is paid there
  await b.db.query(`insert into zt_journeys (org_id, user_id, from_date, from_time, to_date, to_time, destination, purpose) values ($1, $2, '2026-03-03', '07:00', '2026-03-04', '15:00', 'Graz', 'Lieferung')`, [b.orgId, anna]);
  expect(await brief()).toEqual(['Anna Arm Taggeld 5 eur, 1 da null', 'Bert Bein Taggeld 3 eur, 1 da null']);
  // a short one before the tour is worth nothing, and the tour is
  await b.db.query(`update zt_journeys set from_time = '05:00', to_date = '2026-03-03', to_time = '07:30'`);
  expect((await brief())[0]).toBe('Anna Arm Taggeld 15 eur, 3 da null');
  await b.db.query(`update zt_journeys set from_time = '07:00', to_date = '2026-03-04', to_time = '15:00', refused = 'kein Anspruch'`);
  // the office has decided that nothing is due for one abroad
  await b.db.query(`update zt_journeys set refused = null, country = 'DE', from_date = '2026-03-03', from_time = '19:00', to_date = '2026-03-03', to_time = '20:00'`);
  const open = (await brief())[0];
  await b.db.query(`update zt_journeys set nothing_due = true`);
  expect([open, (await brief())[0]]).toEqual(['Anna Arm Taggeld 10 eur, 2 da null', 'Anna Arm Taggeld 15 eur, 3 da null']);
  await b.db.query(`update zt_journeys set nothing_due = false, country = null, from_time = '07:00', to_date = '2026-03-04', to_time = '15:00', refused = 'kein Anspruch'`);
  expect((await brief())[0]).toBe('Anna Arm Taggeld 15 eur, 3 da null');
  await b.db.query(`delete from zt_journeys`);
  // a day of which only the length is known cannot be counted, and that is said
  const untimed = async () => daysWithoutTimes(await b.org(), await payrollMonth(b.db, await b.session(boss), 2026, 3));
  expect(await untimed()).toEqual([]);
  await b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, break_minutes, type, location, source) values ($1,$2,'2026-03-12',540,0,'work','field','manual')`, [b.orgId, bert]);
  expect(await untimed()).toEqual([{ name: 'Bert Bein', days: 1 }]);
  await b.db.query(`delete from zt_time_entries where date = '2026-03-12'`);
  // the last night of somebody who leaves is paid with the last month
  await tour('2026-03-31T20:00:00Z', '2026-04-01T01:00:00Z');
  const march = async () => (await brief()).find((x) => x.startsWith('Bert'));
  expect(await march()).toBe('Bert Bein Taggeld 5 eur, 2 da null');
  await b.db.query(`update zt_users set employment = employment || '{"endDate":"2026-03-31"}' where id = $1`, [bert]);
  expect(await march()).toBe('Bert Bein Taggeld 8 eur, 3 da null');
  // unless they come back in the next month, which pays its own hours
  await b.db.query(`update zt_users set employment = (employment - 'endDate') || jsonb_build_object('startDate', '2026-04-02', 'stays', jsonb_build_array(employment || '{"startDate":"2026-01-01","workDays":[1,2,3,4,5]}')) where id = $1`, [bert]);
  expect(await march()).toBe('Bert Bein Taggeld 5 eur, 2 da null');
  await b.db.query(`update zt_users set employment = employment - 'endDate' - 'stays' - 'startDate' where id = $1`, [bert]);
});
