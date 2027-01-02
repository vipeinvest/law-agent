import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as absences from '@/app/api/absences/route';
import * as corrections from '@/app/api/corrections/route';
import * as holiday from '@/app/api/admin/company-holiday/route';
import * as correction from '@/app/api/corrections/[id]/route';
import { de } from '@/i18n/core';
import { addDays, toISODate } from '@/domain/time';
import { leaveAct, leaveActSchema, leaveView } from '@/lib/tablet-leave';
import { absenceCalendar } from '@/lib/team-absences';
import { savedText } from '@/lib/absence-text';
import { getLastMails } from '@/lib/mail';
import { evaluateUserMonth } from '@/lib/period';

/** Absences that take some hours of a day. */
let b: Bench;
let nina: string;
let max: string;
beforeAll(async () => {
  b = await createBench();
  nina = await b.addUser('manager', 'Nina Lead');
  max = await b.addUser('employee', 'Max Muster', {}, nina);
});
afterAll(async () => b.close());
beforeEach(async () => {
  for (const t of ['zt_time_entries', 'zt_corrections', 'zt_periods', 'zt_absences']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
});
const ask = (more: object) => b.call(absences.POST, { body: { dateFrom: '2026-11-10', dateTo: '2026-11-10', type: 'special_leave', ...more } });
const credit = async () => (await evaluateUserMonth(b.db, await b.org(), await b.user(max), 2026, 11)).summary.days[9].creditMinutes;

it('is asked for with the hours, which the manager reads', async () => {
  await b.as(max);
  const r = await ask({ minutes: 95 });
  expect([r.status, r.body.absence.minutes, r.body.absence.half_day]).toEqual([201, 95, true]);
  expect(JSON.stringify(getLastMails().at(-1))).toContain('1:35 h');
  await b.as(nina);
  await b.db.query(`delete from zt_absences where org_id = $1`, [b.orgId]);
  expect((await ask({ userId: max, minutes: 95 })).status).toBe(201);
  expect(await credit()).toBe(95);
  // the rest of the day is still to be worked, so something else can stand beside it
  expect((await ask({ userId: max, type: 'other', halfDay: true })).status).toBe(201);
  expect((await ask({ userId: max, type: 'other', minutes: 145 })).status).toBe(201);
  expect((await ask({ userId: max, type: 'other', minutes: 1 })).status).toBe(409);
});

it('several fit into a day as long as their hours do', async () => {
  await b.as(nina);
  const day = (more: object) => ask({ userId: max, ...more }).then((r) => r.status);
  expect([await day({ minutes: 60 }), await day({ minutes: 60, type: 'other' }), await day({ minutes: 120, type: 'time_comp' })]).toEqual([201, 201, 201]);
  expect(await day({ minutes: 241, type: 'unpaid' })).toBe(409);
  await b.db.query(`delete from zt_absences where org_id = $1`, [b.orgId]);
  expect([await day({ type: 'vacation', halfDay: true }), await day({ type: 'time_comp', minutes: 360 }), await day({ type: 'time_comp', minutes: 240 })]).toEqual([201, 409, 201]);
});

it('by a roster the shift says how long the day is', async () => {
  const rosa = await b.addUser('employee', 'Rosa Runde', { targetMode: 'plan' }, nina);
  await b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, status) values ($1,$2,'2026-11-10','08:00','18:00',0,'published')`, [b.orgId, rosa]);
  await b.as(nina);
  expect((await ask({ userId: rosa, minutes: 300 })).status).toBe(201);
  expect((await ask({ userId: rosa, type: 'time_comp', minutes: 301 })).status).toBe(409);
  expect((await ask({ userId: rosa, type: 'time_comp', minutes: 300 })).status).toBe(201);
});

it('more hours than the day has are the whole day, which the form is told', async () => {
  await b.as(max);
  expect((await ask({ minutes: 600 })).body.error).toBe('Der 10.11.2026 hat nur 8:00 h. Bitte den ganzen Tag eintragen.');
  expect((await ask({ minutes: 480 })).status).toBe(201);
});

it('a company holiday takes the whole day also where some hours are off already', async () => {
  await b.as(nina);
  expect((await ask({ userId: max, minutes: 60 })).status).toBe(201);
  expect((await b.call(holiday.POST, { body: { id: randomUUID(), from: '2026-11-09', to: '2026-11-13', userIds: [max], agreed: true, shortIds: [max] } })).body).toMatchObject({ count: 1 });
  const { summary } = await evaluateUserMonth(b.db, await b.org(), await b.user(max), 2026, 11);
  expect([summary.absenceDays.vacation, summary.days[9].targetMinutes, summary.days[9].creditMinutes]).toEqual([5, 480, 480]);
});

it('says hours and not parts of a day', () => {
  expect(savedText({ absence: { status: 'approved', type: 'other', minutes: 95 }, days: 0.21, left: null }, de)).toBe('Eingetragen: 1:35 h.');
});

it('takes hours on one day only, and none for vacation', async () => {
  await b.as(nina);
  expect((await ask({ userId: max, minutes: 95, dateTo: '2026-11-11' })).body.error).toBe('Stunden nur bei eintägigen Abwesenheiten.');
  expect((await ask({ userId: max, minutes: 95, type: 'vacation' })).body.error).toBe('Urlaub und Krankenstand gibt es nur in ganzen oder halben Tagen.');
  for (const minutes of [0, -5, 1.5, 1441]) expect((await ask({ userId: max, minutes })).status, String(minutes)).toBe(400);
});

it('is named with its hours in the calendar and on the tablet', async () => {
  const day = toISODate(new Date(), 'Europe/Vienna');
  await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, half_day, minutes, status) values ($1,$2,$3,$3,'time_comp',true,90,'approved')`, [b.orgId, max, day]);
  const calendar = await absenceCalendar(b.db, await b.session(nina), Number(day.slice(0, 4)), Number(day.slice(5, 7)));
  expect(calendar.rows.find((r) => r.user.id === max)!.cells.find((c) => c.date === day)!.absence).toMatchObject({ half: true, minutes: 90 });
  expect((await leaveView(b.db, await b.org(), await b.user(max))).items).toMatchObject([{ halfDay: true, minutes: 90 }]);
});

it('comes into a closed month by a correction with the same hours', async () => {
  await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, submitted_at) values ($1,$2,2026,11,'submitted',now())`, [b.orgId, max]);
  await b.as(max);
  const r = await b.call(corrections.POST, { body: { action: 'absence_create', absence: { dateFrom: '2026-11-10', dateTo: '2026-11-10', type: 'special_leave', minutes: 95 }, reason: 'Arzt' } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const { rows } = await b.db.query<{ id: string }>(`select id from zt_corrections where org_id = $1`, [b.orgId]);
  await b.as(nina);
  const done = await b.call(correction.PATCH, { params: { id: rows[0].id }, body: { decision: 'apply' } });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  expect((await b.db.query(`select minutes, half_day from zt_absences where org_id = $1`, [b.orgId])).rows).toEqual([{ minutes: 95, half_day: true }]);
});

it('is asked for at the shared tablet as time off in lieu, of one day', async () => {
  const day = addDays(toISODate(new Date(), 'Europe/Vienna'), 20);
  const person = { user: await b.user(max), org: await b.org(), sessionId: 'tablet:1' };
  const at = (more: object) => leaveAct(b.db, person as never, { id: max, email: null, ip: null }, leaveActSchema.parse({ ask: { clientId: crypto.randomUUID(), type: 'time_comp', dateFrom: day, dateTo: day, ...more } }));
  await at({ minutes: 150 });
  expect((await leaveView(b.db, await b.org(), await b.user(max))).items).toMatchObject([{ type: 'time_comp', halfDay: true, minutes: 150, status: 'requested' }]);
  expect(leaveActSchema.safeParse({ ask: { clientId: crypto.randomUUID(), type: 'time_comp', dateFrom: day, dateTo: day, minutes: 0 } }).success).toBe(false);
  await expect(at({ type: 'vacation', dateFrom: addDays(day, 1), dateTo: addDays(day, 1), minutes: 60 })).rejects.toThrow();
  await expect(at({ dateFrom: addDays(day, 1), dateTo: addDays(day, 2), minutes: 60 })).rejects.toThrow();
});
