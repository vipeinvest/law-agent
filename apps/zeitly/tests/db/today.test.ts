import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { addOrg, addUser, openTestDb } from '../support/app';
import type { Db } from '@/db/client';
import { localDateTimeToInstant } from '@/domain/time';
import { evaluateUserMonth } from '@/lib/period';
import type { OrgRow, UserRow } from '@/lib/org';
import { listOrgAbsences } from '@/lib/repo';
import { todayBoard, type ClockNow } from '@/lib/today';

let db: Db;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  vi.useRealTimers();
  await db.close();
});

const DAY = '2026-11-10'; // a Tuesday
const at = (time: string) => localDateTimeToInstant(DAY, time, 'Europe/Vienna');

it('shows who is there, away, expected and missing at half past nine', async () => {
  const org = await addOrg(db, 'firma');
  const contract = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], startDate: '2026-01-01' };
  const ids: Record<string, string> = {};
  const add = async (name: string, more = {}, active = true) => (ids[name] = await addUser(db, org, `${name.toLowerCase()}@firma.at`, { name, active, employment: { ...contract, ...more } }));
  for (const n of ['Arno', 'Bea', 'Cem', 'Dora', 'Emil', 'Fini', 'Gabi', 'Hugo', 'Ines', 'Neo']) await add(n);
  await add('Jan', { workDays: [1] });
  await add('Chefin', { recordsTime: false });
  await add('Weg', {}, false);

  const shift = (who: string, start: string, end: string, status = 'published') => db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status) values ($1,$2,$3,$4,$5,30,$6)`, [org, ids[who], DAY, start, end, status]);
  await shift('Arno', '07:00', '15:30');
  await shift('Bea', '07:00', '15:30');
  await shift('Cem', '12:00', '20:00');
  await shift('Dora', '07:00', '15:30');
  await shift('Emil', '07:00', '15:30', 'draft'); // the team does not know it yet
  await shift('Ines', '07:00', '15:30'); // enters the times by hand
  await shift('Neo', '07:00', '15:30'); // new, has never clocked in
  await shift('Weg', '07:00', '15:30');
  const absence = (who: string, type: string, status: string) => db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-09','2026-11-11',$3,$4)`, [org, ids[who], type, status]);
  await absence('Dora', 'sick', 'approved');
  await absence('Fini', 'vacation', 'requested');
  const book = (who: string, from: string, to: string) => db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source) values ($1,$2,$3,$4,$5,0,'work','office','manual')`, [org, ids[who], DAY, from, to]);
  await book('Gabi', at('06:00'), at('09:00'));
  await db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source) values ($1,$2,'2026-11-03','2026-11-03T06:00:00Z','2026-11-03T14:00:00Z',30,'work','office','timer')`, [org, ids.Bea]);
  for (const d of ['03', '04', '05']) await db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, break_minutes, type, location, source) values ($1,$2,$3,480,0,'work','office','manual')`, [org, ids.Ines, `2026-11-${d}`]);
  const clock = (who: string, started_at: string, location = 'office', break_started_at: string | null = null): ClockNow => ({ user_id: ids[who], name: who, started_at, location, type: 'work', break_started_at });

  // nobody can expect a clock from who has no way to it, books hours only or has not begun yet
  await add('Ohne');
  await add('Paula', { recordMode: 'duration_only' });
  await add('Quirin', { trackingStart: '2026-12-01' });
  await add('Rita');
  for (const n of ['Ohne', 'Paula', 'Quirin', 'Rita']) await shift(n, '07:00', '15:30');
  await db.query(`update zt_users set invited_at = '2026-11-01' where org_id = $1 and name not in ('Ohne', 'Rita')`, [org]);
  await db.query(`insert into zt_pins (user_id, org_id, pin_hash) values ($1,$2,'x')`, [ids.Rita, org]);
  await db.query(`update zt_users set phone = '0664 1234567' where org_id = $1`, [org]);
  const orgRow = (await db.query<OrgRow>(`select * from zt_orgs where id = $1`, [org])).rows[0];
  const users = (await db.query<UserRow>(`select * from zt_users where org_id = $1 order by name`, [org])).rows;
  const employees = [];
  for (const u of users) employees.push(await evaluateUserMonth(db, orgRow, u, 2026, 11));
  const clocks = [clock('Arno', at('07:02')), clock('Hugo', at('08:00'), 'field', at('09:20'))];
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(at('09:30')) });
  const rows = await todayBoard(db, orgRow, employees, clocks, await listOrgAbsences(db, org, '2026-11-01', '2026-11-30', 'requested'));
  expect(rows.map((r) => [r.state, r.name, r.detail, r.onBreak]).sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
    ['working', 'Arno', 'seit 07:02', false],
    ['late', 'Bea', 'geplant 07:00–15:30', false],
    ['expected', 'Cem', 'ab 12:00', false],
    ['away', 'Dora', 'Krankenstand', false],
    ['open', 'Emil', '', false],
    ['away', 'Fini', 'Urlaub beantragt', false],
    ['done', 'Gabi', 'bis 09:00', false],
    ['working', 'Hugo', 'seit 08:00, Außendienst', true],
    ['planned', 'Ines', 'geplant 07:00–15:30', false],
    ['off', 'Jan', '', false],
    ['late', 'Neo', 'geplant 07:00–15:30', false],
    ['planned', 'Ohne', 'geplant 07:00–15:30', false],
    ['planned', 'Paula', 'geplant 07:00–15:30', false],
    ['planned', 'Quirin', 'geplant 07:00–15:30', false],
    ['late', 'Rita', 'geplant 07:00–15:30', false],
  ]);
  // the number is there when somebody is missing, or is free and might stand in
  expect(rows.filter((r) => r.phone).map((r) => [r.name, r.phone]).sort()).toEqual([['Bea', '0664 1234567'], ['Jan', '0664 1234567'], ['Neo', '0664 1234567'], ['Rita', '0664 1234567']]);
  const old = [clock('Arno', localDateTimeToInstant('2026-11-08', '07:00', 'Europe/Vienna'))];
  expect((await todayBoard(db, orgRow, employees, old, [])).some((r) => r.name === 'Arno')).toBe(false);
});
