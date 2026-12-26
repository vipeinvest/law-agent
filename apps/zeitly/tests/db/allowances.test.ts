/** Allowances that follow from the records: counted each month, entered with one tap, never twice. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as api from '@/app/api/admin/pay-items/route';
import type { Allowance } from '@/domain/allowances';
import { suggestions } from '@/lib/allowances';
import { payrollMonth } from '@/lib/export/common';
import { payItems } from '@/lib/pay-items';

let b: Bench;
let boss: string, nina: string, lena: string, anna: string, bert: string, dep: string;
const FIELD: Allowance = { id: '11111111-1111-4111-8111-111111111111', label: 'Außendienst', code: '4200', kind: 'place', place: 'field', minMinutes: 0, days: 'all', unit: 'eur', amount: 12.5, departmentId: null };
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
  await b.db.query(`update zt_orgs set settings = settings - 'allowances' where id = $1`, [b.orgId]);
  await b.as(boss);
  for (const d of ['02', '03', '04']) await b.db.query(`update zt_time_entries set location = 'field' where id = $1`, [await b.entry(anna, `2026-03-${d}`, '08:00', '13:00')]);
  await b.entry(bert, '2026-03-02', '08:00', '13:00');
});

const save = (rules: Allowance[], known: Allowance[] = []) => b.call(api.PATCH, { method: 'PATCH', body: { known, rules } });
const open = async (who = boss) => {
  const s = await b.session(who);
  return suggestions(s.org, await payrollMonth(b.db, s, 2026, 3), await payItems(b.db, s, 2026, 3));
};
const brief = async () => (await open()).map((x) => `${x.name} ${x.label} ${x.qty} ${x.unit}, ${x.days} da ${x.there}`);
const take = async (list?: Array<{ rule: string; userId: string; qty: number }>) => b.call(api.POST, { body: { action: 'take', year: 2026, month: 3, picks: (list ?? (await open())).map(({ rule, userId, qty }) => ({ rule, userId, qty })) } });
const items = async () => (await payItems(b.db, await b.session(boss), 2026, 3)).map((i) => `${i.name} ${i.code} ${i.label} ${i.qty} ${i.unit}`).sort();

it('counts for everybody, is entered once, and later says only the difference', async () => {
  expect((await save([FIELD, WORK])).status).toBe(200);
  expect(await brief()).toEqual(['Anna Arm Außendienst 37.5 eur, 3 da 0', 'Anna Arm Essensgeld 3 st, 3 da 0', 'Bert Bein Essensgeld 1 st, 1 da 0']);
  const list = await open();
  expect((await take(list)).body).toEqual({ count: 3 });
  expect(await items()).toEqual(['Anna Arm  Essensgeld 3 st', 'Anna Arm 4200 Außendienst 37.5 eur', 'Bert Bein  Essensgeld 1 st']);
  expect(await open()).toEqual([]);
  expect((await take(list)).status).toBe(409); // once more from another window
  expect(await items()).toHaveLength(3);
  // corrected afterwards: one day at the office, and one more for the other
  await b.db.query(`update zt_time_entries set location = 'office' where user_id = $1 and date = '2026-03-04'`, [anna]);
  await b.entry(bert, '2026-03-05', '08:00', '13:00');
  expect(await brief()).toEqual(['Anna Arm Außendienst -12.5 eur, 2 da 37.5', 'Bert Bein Essensgeld 1 st, 2 da 1']);
  await take();
  expect(await open()).toEqual([]);
  const { rows } = await b.db.query<{ after: Record<string, unknown> }>(`select after from zt_audit_log where action = 'pay_item.create' and after->>'qty' = '37.5'`);
  expect(rows[0].after).toMatchObject({ label: 'Außendienst', qty: 37.5, counted: true });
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
