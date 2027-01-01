import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as usersApi from '@/app/api/admin/users/route';
import * as exportApi from '@/app/api/me/export/route';
import * as meApi from '@/app/api/me/route';
import type { Replacement } from '@/lib/replacement';

/** The number people can be called at: set by themselves or the office, shown to whoever looks for somebody. */
let b: Bench;
let boss: string, nina: string, eva: string, tom: string;
const phoneOf = async (id: string) => (await b.db.query<{ phone: string | null }>(`select phone from zt_users where id = $1`, [id])).rows[0].phone;
const log = async () => (await b.db.query<{ action: string; before: { phone?: string | null } | null; after: { phone?: string | null } }>(`select action, before, after from zt_audit_log where action like 'user.%' order by at, id`)).rows;

beforeAll(async () => {
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  eva = await b.addUser('employee', 'Eva Frei', {}, nina);
  tom = await b.addUser('employee', 'Tom Voll', {}, nina);
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`update zt_users set phone = null`);
  await b.db.query(`delete from zt_audit_log`);
});

it('people set their own number and take it out again; the log does not name it', async () => {
  await b.as(eva);
  expect((await b.call(meApi.PATCH, { method: 'PATCH', body: { phone: ' 0664  1234567 ' } })).status).toBe(200);
  expect([await phoneOf(eva), await phoneOf(tom)]).toEqual(['0664 1234567', null]);
  // what an hour costs the company is its own calculation
  await b.db.query(`update zt_users set employment = coalesce(employment, '{}'::jsonb) || '{"hourlyCost":42,"helper":true,"weeklyMinutes":1800,"stays":[{"endDate":"2020-01-31","helper":true}]}' where id = $1`, [eva]);
  const file = await exportApi.GET(new Request('http://test/api/me/export?format=json'), { params: {} } as never);
  const { profile } = await file.json();
  expect([profile.phone, profile.employment.weeklyMinutes, JSON.stringify(profile.employment).match(/hourlyCost|helper/), profile.employment.stays]).toEqual(['0664 1234567', 1800, null, [{ endDate: '2020-01-31' }]]);
  const wrong = await b.call(meApi.PATCH, { method: 'PATCH', body: { phone: 'bitte mailen' } });
  expect([wrong.status, wrong.body.error]).toEqual([400, 'Bitte prüfe die Telefonnummer, z. B. +43 664 1234567.']);
  expect(await phoneOf(eva)).toBe('0664 1234567');
  expect((await b.call(meApi.PATCH, { method: 'PATCH', body: {} })).status).toBe(400);
  expect((await b.call(meApi.PATCH, { method: 'PATCH', body: { phone: null } })).status).toBe(200);
  expect(await phoneOf(eva)).toBeNull();
  expect((await log()).map((x) => [x.action, x.before?.phone, x.after.phone])).toEqual([['user.phone', null, 'hinterlegt'], ['user.phone', 'hinterlegt', null]]);
  expect(JSON.stringify(await log())).not.toContain('1234567');
});

it('the office enters it, and a form that does not name it leaves it alone', async () => {
  await b.as(boss);
  expect((await b.call(usersApi.PATCH, { method: 'PATCH', body: { id: tom, phone: '+43 (0) 664 7654321' } })).status).toBe(200);
  expect((await b.call(usersApi.PATCH, { method: 'PATCH', body: { id: tom, name: 'Tom Voll' } })).status).toBe(200);
  expect(await phoneOf(tom)).toBe('+43 (0) 664 7654321');
  expect((await b.call(usersApi.PATCH, { method: 'PATCH', body: { id: tom, phone: 'x' } })).status).toBe(400);
  expect(JSON.stringify(await log())).not.toContain('7654321');
  await b.as(nina);
  expect((await b.call(usersApi.PATCH, { method: 'PATCH', body: { id: tom, phone: '' } })).status).toBe(401);
  expect(await phoneOf(tom)).toBe('+43 (0) 664 7654321');
});

it('whoever looks for a replacement sees it', async () => {
  await b.db.query(`update zt_users set phone = '0664 1234567' where id = $1`, [tom]);
  const { rows } = await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, created_by) values ($1,$2,current_date + 10,'08:00','12:00',0,'office','draft',$3) returning id`, [b.orgId, eva, nina]);
  await b.as(nina);
  const r = await b.call(shiftsApi.POST, { body: { action: 'candidates', id: rows[0].id } });
  expect((r.body as Replacement).candidates.find((c) => c.userId === tom)?.phone).toBe('0664 1234567');
  await b.as(eva);
  expect((await b.call(shiftsApi.POST, { body: { action: 'candidates', id: rows[0].id } })).status).toBe(401);
});
