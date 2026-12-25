import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, TZ, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as fileRoute from '@/app/api/calendar/dienstplan.ics/route';
import * as linkRoute from '@/app/api/me/calendar/route';
import * as usersRoute from '@/app/api/admin/users/route';
import { isPlanned } from '@/lib/calendar-link';
import { hmac } from '@/lib/crypto';
import { env } from '@/lib/env';
import { addDays, toISODate } from '@/domain/time';

/** The own shifts in the calendar of a phone, by a secret address. */
let b: Bench;
let max: string, eva: string, admin: string;
const at = (n: number) => addDays(toISODate(new Date(), TZ), n);
beforeAll(async () => {
  b = await createBench();
  max = await b.addUser('employee', 'Max Muster');
  eva = await b.addUser('employee', 'Eva Kollegin');
  admin = await b.addUser('admin', 'Ada Admin');
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_calendar_links', 'zt_shifts', 'zt_absences', 'zt_audit_log']) await b.db.query(`delete from ${t}`);
  await b.db.query(`update zt_users set active = true, lang = null`);
  await b.as(max);
});
const shift = async (user: string, date: string, start: string, end: string, more: { status?: string; note?: string } = {}) =>
  (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status, note) values ($1,$2,$3,$4,$5,30,$6,$7) returning id`, [b.orgId, user, date, start, end, more.status ?? 'published', more.note ?? null])).rows[0].id;
const create = async () => (await b.call(linkRoute.POST, { method: 'POST', body: {} })).body.url as string;
const read = async (url: string) => {
  const res = await fileRoute.GET(new Request(url), { params: {} });
  return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
};

it('holds the own published shifts and nothing else, without a login', async () => {
  const id = await shift(max, at(3), '22:00', '06:00', { note: 'Schlüssel bei Eva' });
  await shift(max, at(4), '08:00', '12:00', { status: 'draft' });
  await shift(eva, at(3), '08:00', '12:00');
  const url = await create();
  const r = await read(url);
  expect([r.status, r.type]).toEqual([200, 'text/calendar; charset=utf-8']);
  expect(r.text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  expect(r.text).toContain(`UID:${id}@`);
  expect(r.text).not.toContain('Schlüssel');
  const time = (k: string) => r.text.match(new RegExp(`${k}:(\\d{8})T(\\d{6})Z`))!;
  // a night shift ends the next day
  const parse = (m: RegExpMatchArray) => Date.parse(`${m[1].replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3')}T${m[2].replace(/(\d\d)(\d\d)(\d\d)/, '$1:$2:$3')}Z`);
  const hours = (parse(time('DTEND')) - parse(time('DTSTART'))) / 3600_000;
  expect([7, 8, 9]).toContain(hours);
});

it('leaves out days off and does not say why', async () => {
  await shift(max, at(3), '08:00', '12:00');
  await shift(max, at(5), '08:00', '12:00');
  const url = await create();
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,'sick','approved')`, [b.orgId, max, at(3)]);
  const { text } = await read(url);
  expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  expect(text).not.toMatch(/sick|Krank/i);
});

it('a new link ends the old one, blocking ends both, and so does the end of the account', async () => {
  const first = await create();
  const second = await create();
  expect([(await read(first)).status, (await read(second)).status]).toEqual([404, 200]);
  expect((await b.db.query<{ used_at: string | null }>(`select used_at from zt_calendar_links`)).rows[0].used_at).not.toBeNull();
  await b.db.query(`update zt_users set active = false where id = $1`, [max]);
  expect((await read(second)).status).toBe(404);
  await b.db.query(`update zt_users set active = true where id = $1`, [max]);
  await b.as(max);
  expect((await b.call(linkRoute.DELETE, { method: 'DELETE', body: {} })).status).toBe(200);
  expect((await read(second)).status).toBe(404);
  expect((await read(second.replace(/k=.*/, 'k=x'))).status).toBe(404);
  expect((await b.db.query<{ action: string }>(`select action from zt_audit_log order by id`)).rows.map((r) => r.action)).toEqual(['calendar.link', 'calendar.link', 'calendar.unlink']);
  expect(JSON.stringify((await b.db.query(`select * from zt_audit_log`)).rows)).not.toContain(second.split('k=')[1]);
});

it('speaks the language of the person', async () => {
  await shift(max, at(3), '08:00', '12:00');
  await b.db.query(`update zt_users set lang = 'en' where id = $1`, [max]);
  expect((await read(await create())).text).toContain('SUMMARY:Shift: ');
});

it('ends for good when an admin ends the access or takes the address away', async () => {
  for (const change of [{ active: false }, { email: null }]) {
    await b.as(max);
    const url = await create();
    await b.as(admin);
    expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id: max, ...change } })).status).toBe(200);
    await b.db.query(`update zt_users set active = true, email = 'max@example.at' where id = $1`, [max]);
    expect((await read(url)).status).toBe(404);
    await b.db.query(`insert into zt_sessions (user_id, token_hash, expires_at) values ($1,$2, now() + interval '1 day') on conflict do nothing`, [max, hmac(env.sessionSecret || 'dev', `token-${max}`)]);
  }
});

it('keeps what was worked before a day off and names the usual place', async () => {
  await b.db.query(`update zt_orgs set settings = settings || $2 where id = $1`, [b.orgId, JSON.stringify({ places: { list: ['site:Filiale Graz', 'office'], standard: 'site:Filiale Graz' } })]);
  await shift(max, at(-2), '08:00', '12:00');
  await b.db.query(`update zt_shifts set location = 'site:Filiale Graz'`);
  await b.entry(max, at(-2), '08:00', '10:00', 0);
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,'sick','approved')`, [b.orgId, max, at(-2)]);
  const { text } = await read(await create());
  expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  expect(text).toContain('LOCATION:Filiale Graz');
});

it('is offered to whoever still finds a shift in the plan', async () => {
  const id = await shift(max, at(3), '08:00', '12:00');
  await b.db.query(`update zt_shifts set user_id = $2, status = 'draft', published = $3 where id = $1`, [id, eva, JSON.stringify({ userId: max, date: at(3), start: '08:00', end: '12:00', breakMinutes: 0, location: 'office', note: null })]);
  expect([await isPlanned(b.db, max), await isPlanned(b.db, eva)]).toEqual([true, false]);
});
