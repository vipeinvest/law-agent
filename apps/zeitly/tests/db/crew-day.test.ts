import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as route from '@/app/api/entries/crew/route';
import { crewDay } from '@/lib/crew-day';
import { toISODate } from '@/domain/time';
import { evaluateUserMonth } from '@/lib/period';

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

  it('an evening that ends after midnight, with the way home', async () => {
    const evening = [drive('14:00', '15:00', [crew[0]]), work('15:00', '01:00', 30), drive('01:00', '02:00', [crew[1]])];
    const r = await send(evening);
    expect([r.status, r.body]).toEqual([201, { people: 3, created: 9 }]);
    const { rows } = await b.db.query<{ line: string }>(
      `select e.type || ' ' || e.date || ' ' || to_char(e.start_at at time zone 'Europe/Vienna', 'DD HH24:MI') || '-' || to_char(e.end_at at time zone 'Europe/Vienna', 'DD HH24:MI') as line from zt_time_entries e where e.user_id = $1 order by e.start_at`, [crew[0]]);
    expect(rows.map((x) => x.line)).toEqual(['travel 2026-11-12 12 14:00-12 15:00', 'work 2026-11-12 12 15:00-13 01:00', 'ride 2026-11-13 13 01:00-13 02:00']);
    // the same once more on the next evening: the way home belongs to the day before
    const s = await b.session(gerhard);
    expect((await crewDay(b.db, s, '2026-11-13')).before).toMatchObject({ date: DAY, parts: evening.map(({ start, end }) => ({ start, end })) });
    expect((await send(evening, crew, '2026-11-13')).status).toBe(201);
    expect((await crewDay(b.db, s, '2026-11-14')).before).toMatchObject({ date: '2026-11-13', parts: evening.map(({ start, end }) => ({ start, end })) });
    // nobody is booked twice in one night
    expect((await send([work('00:30', '03:00')], crew, '2026-11-14')).body.error).toBe('Anton Monteur hat in dieser Zeit schon eine Buchung. Bitte die Seite neu laden.');
    await b.db.query(`delete from zt_time_entries where org_id = $1`, [b.orgId]);
    await send([work('00:30', '03:00')], [crew[2]], '2026-11-13');
    expect((await send(evening)).status).toBe(409);
  });

  it('the morning before an evening that ends after midnight stays on its day', async () => {
    expect((await send([work('08:00', '12:00'), work('18:00', '03:00')])).status).toBe(201);
    const { rows } = await b.db.query<{ date: string }>(`select date::text from zt_time_entries where user_id = $1`, [crew[0]]);
    expect(rows.map((x) => x.date)).toEqual([DAY, DAY]);
  });

  it('several days entered at the same moment stay days of their own', async () => {
    const at = new Date('2026-11-12T08:00:00Z');
    for (const u of crew.slice(0, 2))
      for (const [date, from, to] of [['2026-11-09', '07', '11'], ['2026-11-10', '12', '16'], ['2026-11-11', '08', '14']])
        await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, type, location, source, created_by, created_at) values ($1,$2,$3,$4,$5,0,'work','field','manual',$6,$7)`, [b.orgId, u, date, `${date}T${from}:00:00Z`, `${date}T${to}:00:00Z`, gerhard, at]);
    const s = await b.session(gerhard);
    expect((await crewDay(b.db, s, DAY)).before).toMatchObject({ date: '2026-11-11', parts: [{ start: '09:00', end: '15:00' }] });
    expect((await crewDay(b.db, s, '2026-11-11')).before).toMatchObject({ date: '2026-11-10', parts: [{ start: '13:00', end: '17:00' }] });
  });

  it('a night into a month that is closed or a day to come is refused', async () => {
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, submitted_at) values ($1,$2,2026,12,'approved',now())`, [b.orgId, crew[1]]);
    expect((await send([work('15:00', '23:30'), work('00:30', '01:30')], crew, '2026-11-30')).status).toBe(409);
    expect(await stored()).toEqual([]);
    const today = toISODate(new Date(), 'Europe/Vienna');
    expect((await send([work('15:00', '23:30'), work('00:30', '01:30')], crew, today)).status).toBe(400);
  });

  it('whoever records hours only gets the whole evening on its day', async () => {
    const hours = await b.addUser('employee', 'Nina Dauer', { recordMode: 'duration_only' }, gerhard);
    expect((await send([work('15:00', '23:30', 30), work('00:00', '01:00')], [hours])).status).toBe(201);
    const { rows } = await b.db.query(`select date::text, duration_minutes, break_minutes from zt_time_entries where user_id = $1 order by created_at, duration_minutes desc`, [hours]);
    expect(rows).toEqual([{ date: DAY, duration_minutes: 480, break_minutes: 30 }, { date: DAY, duration_minutes: 60, break_minutes: 30 }]);
    await b.db.query(`update zt_users set active = false where id = $1`, [hours]);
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
    expect((await send([work('15:00', '07:00')])).body.error).toBe('15:00 bis 07:00 sind 16:00 Stunden. Bitte Beginn und Ende prüfen.');
    expect((await send([work('07:00', '07:00')])).status).toBe(400);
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

  it('standby on the day or a clock for it stands in nobody\'s way', async () => {
    const hours = await b.addUser('employee', 'Erna Dauer', { recordMode: 'duration_only' }, gerhard);
    const standby = (id: string, from: string, to: string) => b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, type, location) values ($1,$2,$3::timestamptz::date,$3,$4,'oncall','remote')`, [b.orgId, id, from, to]);
    await standby(crew[0], '2026-11-11T16:00:00Z', '2026-11-12T06:00:00Z');
    await standby(hours, '2026-11-12T16:00:00Z', '2026-11-13T06:00:00Z');
    await b.db.query(`insert into zt_timers (user_id, org_id, started_at, type) values ($1,$2,'2026-11-12T05:00:00Z','oncall')`, [crew[1], b.orgId]);
    const r = await send([work('06:30', '15:00', 30)], [crew[0], crew[1], hours]);
    expect([r.status, r.body]).toEqual([201, { people: 3, created: 3 }]);
    expect((await crewDay(b.db, await b.session(gerhard), DAY)).people.find((p) => p.id === crew[1])!.state).toBeNull();
    await b.db.query(`update zt_users set active = false where id = $1`, [hours]);
  });

  it('gives those who record hours only the same hours as the others', async () => {
    const hours = await b.addUser('employee', 'Frida Dauer', { recordMode: 'duration_only' }, gerhard);
    const { rows } = await b.db.query<{ settings: object }>(`select settings from zt_orgs where id = $1`, [b.orgId]);
    await b.db.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || '{"fixedBreakAgreement":true,"autoBreakDeduction":true}'::jsonb where id = $1`, [b.orgId]);
    const worked = async (id: string, date: string) => (await evaluateUserMonth(b.db, await b.org(), await b.user(id), Number(date.slice(0, 4)), Number(date.slice(5, 7)))).summary.days.find((d) => d.date === date)!.workedMinutes;
    try {
      expect((await send([work('07:00', '15:30', 30)], [crew[0], hours])).status).toBe(201);
      expect([await worked(crew[0], DAY), await worked(hours, DAY)]).toEqual([480, 480]);
      expect((await send([work('07:00', '12:00'), work('13:00', '16:00')], [crew[0], hours], '2026-11-11')).status).toBe(201);
      expect([await worked(crew[0], '2026-11-11'), await worked(hours, '2026-11-11')]).toEqual([480, 480]);
      // the night in which the clocks go back
      expect((await send([work('01:00', '05:00')], [crew[0], hours], '2026-10-25')).status).toBe(201);
      expect([await worked(crew[0], '2026-10-25'), await worked(hours, '2026-10-25')]).toEqual([300, 300]);
    } finally {
      await b.db.query(`update zt_orgs set settings = $2 where id = $1`, [b.orgId, JSON.stringify(rows[0].settings)]);
      await b.db.query(`update zt_users set active = false where id = $1`, [hours]);
    }
  });

  it('remembers those who record hours only in the crew of the day before', async () => {
    const hours = await b.addUser('employee', 'Gitta Dauer', { recordMode: 'duration_only' }, gerhard);
    await send([work('07:30', '16:00', 30)], [crew[0], hours]);
    const { before } = await crewDay(b.db, await b.session(gerhard), '2026-11-13');
    expect(before).toMatchObject({ date: DAY, parts: [{ start: '07:30', end: '16:00', breakMinutes: 30 }] });
    expect([...before!.userIds].sort()).toEqual([crew[0], hours].sort());
    // hours that were entered for somebody else on their own do not belong to the crew
    const other = await b.addUser('employee', 'Hanna Dauer', { recordMode: 'duration_only' }, gerhard);
    await send([work('08:00', '12:00')], [other]);
    const after = await crewDay(b.db, await b.session(gerhard), '2026-11-13');
    expect(after.before!.userIds).not.toContain(other);
    // and who has hours on the day already cannot get them a second time
    expect((await crewDay(b.db, await b.session(gerhard), DAY)).people.find((p) => p.id === other)).toMatchObject({ state: 'schon gebucht: 4:00 h', booked: ['4:00 h'] });
    // two crews on one day: whoever came with the other one is not mixed in
    await send([work('09:00', '12:00')], [crew[1], crew[2]], '2026-11-11');
    await send([work('08:00', '12:00')], [crew[0], other], '2026-11-11');
    expect([...(await crewDay(b.db, await b.session(gerhard), DAY)).before!.userIds].sort()).toEqual([crew[1], crew[2]].sort());
    // a day of hours only has no times to begin with, so the one before it counts
    await send([work('08:00', '12:00')], [hours, other], '2026-11-13');
    expect((await crewDay(b.db, await b.session(gerhard), '2026-11-14')).before!.date).toBe(DAY);
    await b.db.query(`update zt_users set active = false where id = $1`, [other]);
    await b.db.query(`update zt_users set active = false where id = $1`, [hours]);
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
