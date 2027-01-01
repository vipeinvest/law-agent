import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as split from '@/app/api/entries/[id]/split/route';

/** Somebody clocks the whole day and says afterwards what it was for. */
let b: Bench;
let kern: string, lead: string, other: string, a: string, c: string, entry: string;
const parts = (list: Array<{ projectId: string | null; minutes: number; note?: string }>, id = entry) => b.call(split.POST, { params: { id }, body: { parts: list } });
const rows = async () => (await b.db.query<{ id: string; s: string; e: string; break_minutes: number; project_id: string | null; note: string | null; source: string; location: string }>(`select id, to_char(start_at at time zone 'Europe/Vienna', 'HH24:MI') as s, to_char(end_at at time zone 'Europe/Vienna', 'HH24:MI') as e, break_minutes, project_id, note, source, location from zt_time_entries where user_id = $1 and deleted_at is null order by start_at`, [kern])).rows;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-08T16:00:00Z') });
  b = await createBench();
  lead = await b.addUser('manager', 'Miriam Auer');
  kern = await b.addUser('employee', 'Sophie Kern', { startDate: '2026-01-01' }, lead);
  other = await b.addUser('employee', 'Emir Hadzic');
  [a, c] = await Promise.all(['A', 'C'].map(async (code) => (await b.db.query<{ id: string }>(`insert into zt_projects (org_id, code, name) values ($1,$2,$2) returning id`, [b.orgId, code])).rows[0].id));
});
beforeEach(async () => {
  await b.db.query(`delete from zt_time_entries where org_id = $1`, [b.orgId]);
  entry = (await b.db.query<{ id: string }>(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, source, created_by, project_id, note, location) values ($1,$2,'2026-09-08','2026-09-08T06:00:00Z','2026-09-08T14:30:00Z',30,'timer',$2,$3,'Pläne','remote') returning id`, [b.orgId, kern, a])).rows[0].id;
  await b.as(kern);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

it('gives some of the hours to other projects, the rest stays as it is', async () => {
  expect((await parts([{ projectId: c, minutes: 120, note: ' Besprechung ' }, { projectId: null, minutes: 30 }])).status).toBe(200);
  expect(await rows()).toMatchObject([
    { id: entry, s: '08:00', e: '14:00', break_minutes: 30, project_id: a, note: 'Pläne', source: 'timer', location: 'remote' },
    { s: '14:00', e: '16:00', break_minutes: 0, project_id: c, note: 'Besprechung', source: 'timer', location: 'remote' },
    { s: '16:00', e: '16:30', break_minutes: 0, project_id: null, note: null, source: 'timer', location: 'remote' },
  ]);
  const { rows: log } = await b.db.query<{ action: string }>(`select action from zt_audit_log where org_id = $1 and entity = 'time_entry' order by at`, [b.orgId]);
  expect(log.map((l) => l.action).sort()).toEqual(['entry.create', 'entry.create', 'entry.update']);
});

it('the whole booking can go to others', async () => {
  expect((await parts([{ projectId: c, minutes: 180, note: 'Statik' }, { projectId: null, minutes: 300 }])).status).toBe(200);
  expect(await rows()).toMatchObject([{ id: entry, s: '08:00', e: '11:00', project_id: c, note: 'Statik' }, { s: '11:00', e: '16:30', break_minutes: 30, project_id: null }]);
});

it('says what does not fit, and changes nothing', async () => {
  expect(await parts([{ projectId: c, minutes: 481 }])).toMatchObject({ status: 400, body: { error: 'Das ist mehr, als in der Buchung steht.' } });
  for (const list of [[], [{ projectId: c, minutes: 0 }], [{ projectId: c, minutes: 1.5 }]]) expect((await parts(list)).status).toBe(400);
  expect((await parts([{ projectId: '33333333-3333-4333-8333-333333333333', minutes: 60 }])).status).toBe(400);
  await b.as(other);
  expect((await parts([{ projectId: c, minutes: 60 }])).status).toBe(403);
  await b.as(kern);
  expect((await parts([{ projectId: c, minutes: 60 }], '33333333-3333-4333-8333-333333333333')).status).toBe(404);
  await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,9,'approved')`, [b.orgId, kern]);
  expect((await parts([{ projectId: c, minutes: 60 }])).status).toBe(409);
  await b.db.query(`delete from zt_periods where org_id = $1`, [b.orgId]);
  expect(await rows()).toHaveLength(1);
});

it('whoever leads the team can do it as well, and it shows', async () => {
  await b.as(lead);
  expect((await parts([{ projectId: c, minutes: 60 }])).status).toBe(200);
  expect((await rows()).map((r) => r.source)).toEqual(['correction', 'correction']);
});

it('where working time is rounded, the day keeps its hours', async () => {
  await b.db.query(`update zt_orgs set settings = settings || '{"roundingMinutes": 15}' where id = $1`, [b.orgId]);
  try {
    // 8:00 h would become 1:15 + 1:15 + 5:45
    expect(await parts([{ projectId: c, minutes: 68 }, { projectId: null, minutes: 68 }])).toMatchObject({ status: 400, body: { error: 'Eure Zeiten werden gerundet. Bitte in Schritten von 15 Minuten aufteilen.' } });
    expect(await rows()).toHaveLength(1);
    expect((await parts([{ projectId: c, minutes: 75 }])).status).toBe(200);
  } finally {
    await b.db.query(`update zt_orgs set settings = settings - 'roundingMinutes' where id = $1`, [b.orgId]);
  }
});

it('what begins after midnight is on the day it begins, as with the clock', async () => {
  const night = (await b.db.query<{ id: string }>(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, source, created_by, project_id) values ($1,$2,'2026-08-31','2026-08-31T18:00:00Z','2026-09-01T02:00:00Z',0,'timer',$2,$3) returning id`, [b.orgId, kern, a])).rows[0].id;
  await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status) values ($1,$2,2026,9,'approved')`, [b.orgId, kern]);
  expect((await parts([{ projectId: c, minutes: 120 }], night)).status).toBe(409);
  await b.db.query(`delete from zt_periods where org_id = $1`, [b.orgId]);
  expect((await parts([{ projectId: null, minutes: 60 }, { projectId: c, minutes: 120 }], night)).status).toBe(200);
  const { rows: days } = await b.db.query(`select date::text, to_char(start_at at time zone 'Europe/Vienna', 'HH24:MI') as s from zt_time_entries where user_id = $1 and start_at < '2026-09-02' and deleted_at is null order by start_at`, [kern]);
  expect(days).toEqual([{ date: '2026-08-31', s: '20:00' }, { date: '2026-09-01', s: '01:00' }, { date: '2026-09-01', s: '02:00' }]);
});
