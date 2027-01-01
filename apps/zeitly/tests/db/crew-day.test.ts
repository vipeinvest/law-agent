import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as route from '@/app/api/entries/crew/route';
import { crewDay } from '@/lib/crew-day';

let b: Bench;
let gerhard: string;
let crew: string[];
let stranger: string;
const DAY = '2026-11-12';
beforeAll(async () => {
  b = await createBench();
  gerhard = await b.addUser('manager', 'Gerhard Vorarbeiter');
  crew = [await b.addUser('employee', 'Anton Monteur', {}, gerhard), await b.addUser('employee', 'Bence Monteur', {}, gerhard), await b.addUser('employee', 'Celina Lehrling', {}, gerhard)];
  stranger = await b.addUser('employee', 'Zoe Andere');
});
afterAll(async () => b.close());
beforeEach(async () => {
  for (const t of ['zt_time_entries', 'zt_periods', 'zt_audit_log', 'zt_absences', 'zt_timers']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.as(gerhard);
});

const work = (start: string, end: string, breakMinutes = 0, more: object = {}) => ({ type: 'work', start, end, breakMinutes, location: 'field', ...more });
const drive = (start: string, end: string, drivers: string[]) => ({ type: 'travel', start, end, drivers, location: 'field' });
const send = (parts: object[], people = crew, date = DAY) => b.call(route.POST, { body: { date, userIds: people, parts } });
const stored = async () => (await b.db.query<{ name: string; type: string; span: string; minutes: number | null; by: string }>(
  `select u.name, e.type, to_char(e.start_at at time zone 'Europe/Vienna', 'HH24:MI') || '-' || to_char(e.end_at at time zone 'Europe/Vienna', 'HH24:MI') as span, e.duration_minutes as minutes, e.created_by as by
     from zt_time_entries e join zt_users u on u.id = e.user_id where e.org_id = $1 and e.deleted_at is null order by u.name, e.start_at`, [b.orgId])).rows;

describe('a day for the whole crew', () => {
  it('books every part for everybody, and only who drove as driving', async () => {
    const r = await send([drive('06:30', '07:30', [crew[0]]), work('07:30', '16:00', 30), drive('16:00', '17:00', [crew[1]])]);
    expect([r.status, r.body]).toEqual([201, { people: 3, created: 9 }]);
    const rows = await stored();
    expect(rows.filter((e) => e.name === 'Anton Monteur').map((e) => `${e.type} ${e.span}`)).toEqual(['travel 06:30-07:30', 'work 07:30-16:00', 'ride 16:00-17:00']);
    expect(rows.filter((e) => e.name === 'Bence Monteur').map((e) => e.type)).toEqual(['ride', 'work', 'travel']);
    expect(rows.filter((e) => e.name === 'Celina Lehrling').map((e) => e.type)).toEqual(['ride', 'work', 'ride']);
    expect(new Set(rows.map((e) => e.by))).toEqual(new Set([gerhard]));
    expect((await b.db.query(`select 1 from zt_audit_log where org_id = $1 and action = 'entry.create'`, [b.orgId])).rows).toHaveLength(9);
  });

  it('by train nobody drove', async () => {
    expect((await send([drive('06:30', '08:00', [])])).status).toBe(201);
    expect(new Set((await stored()).map((e) => e.type))).toEqual(new Set(['ride']));
  });

  it('is all or nothing and says whose day stops it', async () => {
    expect((await send([work('13:00', '16:00')], [crew[1]])).status).toBe(201);
    const again = await send([work('07:00', '15:00', 30)]);
    expect([again.status, again.body.error]).toEqual([409, 'Bence Monteur hat in dieser Zeit schon eine Buchung. Bitte die Seite neu laden.']);
    expect(await stored()).toHaveLength(1);
    // next to what is there already it fits
    expect((await send([work('07:00', '13:00')])).status).toBe(201);
    expect(await stored()).toHaveLength(4);
  });

  it('nobody who is off, whose clock runs or whose month is closed', async () => {
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$3,'sick','approved')`, [b.orgId, crew[2], DAY]);
    const off = await send([work('07:00', '15:00', 30)]);
    expect([off.status, off.body.error]).toEqual([409, 'Celina Lehrling ist an diesem Tag abwesend. Bitte die Seite neu laden.']);
    await b.db.query(`delete from zt_absences where org_id = $1`, [b.orgId]);
    await b.db.query(`insert into zt_timers (user_id, org_id, started_at) values ($1,$2,'2026-11-12T08:00:00Z')`, [crew[0], b.orgId]);
    const clock = await send([work('07:00', '15:00', 30)]);
    expect([clock.status, clock.body.error]).toEqual([409, 'Bei Anton Monteur läuft in dieser Zeit die Uhr. Bitte zuerst beenden.']);
    await b.db.query(`delete from zt_timers where org_id = $1`, [b.orgId]);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, submitted_at) values ($1,$2,2026,11,'approved',now())`, [b.orgId, crew[1]]);
    expect((await send([work('07:00', '15:00', 30)])).status).toBe(409);
    expect(await stored()).toEqual([]);
  });

  it('refuses parts that overlap, a day to come, a driver who was not there and people of others', async () => {
    expect((await send([work('07:00', '12:00'), work('11:00', '15:00')])).body.error).toBe('Die Teile des Tages überschneiden sich.');
    expect((await send([work('15:00', '07:00')])).status).toBe(400);
    expect((await send([work('07:00', '07:20', 30)])).status).toBe(400);
    expect((await send([work('07:00', '15:00')], crew, '2099-01-05')).status).toBe(400);
    expect((await send([drive('07:00', '08:00', [crew[2]])], crew.slice(0, 2))).status).toBe(400);
    expect((await send([work('07:00', '15:00')], [crew[0], crew[0]])).status).toBe(400);
    expect((await send([])).status).toBe(400);
    expect((await send([work('07:00', '15:00')], [crew[0], stranger])).status).toBe(404);
    await b.as(crew[0]);
    expect((await send([work('07:00', '15:00')], [crew[0], crew[1]])).status).toBe(403);
    expect(await stored()).toEqual([]);
  });

  it('two taps at once book once', async () => {
    const r = await Promise.all([send([work('07:00', '15:00')]), send([work('07:00', '15:00')])]);
    expect(r.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await stored()).toHaveLength(3);
  });

  it('whoever records hours only gets the hours', async () => {
    const hours = await b.addUser('employee', 'Dora Dauer', { recordMode: 'duration_only' }, gerhard);
    expect((await send([work('07:00', '15:30', 30), work('16:00', '17:00')], [hours])).status).toBe(201);
    expect((await stored()).map((e) => e.minutes)).toEqual([480, 60]);
    expect((await send([work('07:00', '15:30', 30)], [hours])).status).toBe(409);
  });

  it('the page knows who can be booked, and what the day before looked like', async () => {
    await send([drive('06:30', '07:30', [crew[0]]), work('07:30', '16:00', 30)], crew.slice(0, 2));
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-13','2026-11-13','sick','approved')`, [b.orgId, crew[2]]);
    const s = (await b.session(gerhard))!;
    const page = await crewDay(b.db, s, '2026-11-13');
    expect(page.people.map((p) => [p.name, p.state])).toEqual([['Anton Monteur', null], ['Bence Monteur', null], ['Celina Lehrling', 'abwesend'], ['Dora Dauer', null], ['Gerhard Vorarbeiter', null]]);
    expect(page.before).toEqual({ date: DAY, userIds: crew.slice(0, 2), parts: [{ type: 'travel', start: '06:30', end: '07:30', breakMinutes: 0, location: 'field', projectId: null, drivers: [crew[0]] }, { type: 'work', start: '07:30', end: '16:00', breakMinutes: 30, location: 'field', projectId: null, drivers: [] }] });
    const same = await crewDay(b.db, s, DAY);
    expect(same.people[0]).toMatchObject({ state: null, booked: ['06:30–07:30', '07:30–16:00'] });
    expect(same.before).toBeNull();
  });
});
