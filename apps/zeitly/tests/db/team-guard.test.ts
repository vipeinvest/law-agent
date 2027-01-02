import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { weekPlan } from '@/lib/roster';
import { waitingCount } from '@/lib/team';

/**
 * Whose data a signed-in person may see or change: their own, a manager those of the own team, admins everybody's in
 * the company, nobody anything of another company. Every route needs a decision here; a new one fails until it has one.
 */
const API = path.resolve(__dirname, '../../src/app/api');
const ROUTES: Record<string, 'person' | 'week' | 'export' | 'admin' | 'payroll' | 'self' | 'public' | 'key'> = {
  'absences/[id]': 'person',
  absences: 'person',
  'absences/preview': 'person',
  availability: 'person',
  notices: 'person',
  documents: 'payroll', // admins and payroll, not managers: tests/db/documents.test.ts
  'documents/preview': 'payroll',
  'documents/[id]': 'payroll',
  'notices/read': 'self',
  'admin/staffing': 'self', // tests/db/staffing.test.ts
  'shift-offers/[id]': 'self',
  'shift-handovers/[id]': 'self', // tests/db/handover.test.ts
  'shift-swaps': 'self', // tests/db/swaps.test.ts
  'shift-swaps/[id]': 'self', // tests/db/swaps.test.ts
  'admin/apikeys': 'admin',
  'admin/order': 'admin', // for the owner only: tests/db/orders.test.ts
  'admin/company-holiday': 'week', // tests/db/company-holiday.test.ts
  'admin/departments': 'admin',
  'admin/deputies': 'week', // tests/db/deputies.test.ts
  'admin/vacation-reminders': 'week', // tests/db/vacation-reminders.test.ts
  'admin/time-account': 'week', // bookings for admins only: tests/db/time-account.test.ts
  'admin/import': 'admin',
  'admin/projects/import': 'admin', // tests/db/project-flat.test.ts
  'admin/projects/unused': 'admin', // tests/db/staff-projects.test.ts
  projects: 'self', // no data of anybody: tests/db/staff-projects.test.ts
  'admin/onboarding': 'admin',
  'admin/payroll-questions': 'payroll', // payroll asks, admins answer, not for managers: tests/db/payroll-questions.test.ts
  'admin/pay-items': 'admin', // amounts, not for managers: tests/db/pay-items.test.ts
  'admin/hours': 'admin', // tests/db/change-hours.test.ts
  'admin/fixed-days': 'admin', // tests/db/fixed-days.test.ts
  'admin/oncall': 'week', // tests/db/oncall.test.ts
  'admin/trips': 'admin', // tests/db/trips.test.ts
  'admin/journeys': 'admin', // tests/db/journeys.test.ts
  'admin/expenses': 'admin', // tests/db/expenses.test.ts
  'admin/slips': 'admin', // tests/db/work-slips.test.ts
  'admin/org': 'admin',
  'admin/trade': 'admin',
  'admin/places': 'admin',
  'admin/projects': 'admin',
  'admin/rate-groups': 'admin', // tests/db/rate-groups.test.ts
  'admin/projects/assign': 'admin', // tests/db/project-report.test.ts
  'admin/qualifications': 'week', // tests/db/qualifications.test.ts
  'admin/sick-claims': 'payroll', // tests/db/sick-subsidy.test.ts
  'admin/contract-dates': 'admin',
  'admin/casual': 'payroll', // whoever registers the days of casual workers: tests/db/casual.test.ts
  'admin/pay-terms': 'payroll', // salaries, not for managers: tests/db/all-in.test.ts
  'admin/youth': 'admin', // tests/db/youth-register.test.ts
  'admin/retention': 'admin',
  'admin/close': 'admin', // tests/db/closing.test.ts
  'admin/retention/hold': 'admin',
  'admin/review': 'person',
  'admin/shifts': 'week',
  'admin/tablets': 'admin',
  'admin/timer': 'person',
  'admin/users': 'admin',
  'admin/users/import': 'self', // the plan of the own team for managers: tests/db/week-from-list.test.ts
  'admin/users/invite': 'admin',
  'admin/users/link': 'admin',
  'admin/users/preview': 'admin',
  'admin/users/return': 'admin',
  'admin/vacation': 'admin',
  'corrections/[id]': 'person',
  corrections: 'person',
  'auth/logout': 'public',
  'auth/request': 'public',
  'auth/join': 'public',
  'auth/switch': 'self',
  'auth/verify': 'public',
  'entries/[id]': 'person',
  'entries/[id]/split': 'person',
  'entries/days': 'person',
  'entries/crew': 'person',
  entries: 'person',
  'export/costs': 'admin',
  'export/journal': 'person',
  'export/project': 'export', // tests/db/project-report.test.ts
  'export/inspection': 'export',
  'export/payroll': 'export',
  'export/send': 'export',
  'export/format': 'payroll', // tests/db/payroll-file.test.ts
  'files/[id]': 'admin',
  firms: 'self',
  'firms/link': 'self',
  'firms/decline': 'self',
  'firms/export': 'self',
  health: 'public',
  'internal/housekeeping': 'key',
  'internal/reminders': 'key',
  'internal/late': 'key',
  'internal/orgs': 'key',
  me: 'self', // tests/db/language.test.ts
  'me/export': 'self',
  'me/calendar': 'self',
  'calendar/dienstplan.ics': 'key',
  'export/all': 'admin', // owners only: tests/db/full-export.test.ts
  'export/person': 'admin',
  'export/youth': 'admin',
  'export/trips': 'self', // that of everybody for admins and payroll: tests/db/trips.test.ts
  'onboarding/[token]/file': 'key',
  'onboarding/[token]': 'key',
  oncall: 'self', // tests/db/oncall.test.ts
  trips: 'self', // tests/db/trips.test.ts
  'export/journeys': 'self', // those of everybody for admins and payroll: tests/db/journeys.test.ts
  journeys: 'self', // tests/db/journeys.test.ts
  'export/bad-weather': 'payroll', // tests/db/bad-weather.test.ts
  'admin/bad-weather': 'person', // tests/db/bad-weather.test.ts
  'export/slips': 'admin', // tests/db/work-slips.test.ts
  slips: 'self', // tests/db/work-slips.test.ts
  'slips/[id]': 'self', // also for admins: tests/db/work-slips.test.ts
  'export/expenses': 'self', // those of everybody for admins and payroll: tests/db/expenses.test.ts
  expenses: 'self', // tests/db/expenses.test.ts
  'expenses/[id]': 'self', // also for admins and payroll: tests/db/expenses.test.ts
  periods: 'person',
  pins: 'person',
  signup: 'public',
  'signup/verify': 'public',
  'plan/adopt': 'person',
  tablet: 'key',
  'tablet/clock': 'key',
  'tablet/leave': 'key',
  'tablet/times': 'key',
  'tablet/pair': 'public',
  timer: 'self',
  'v1/[...path]': 'key',
};
const routeFiles = (dir = API): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routeFiles(path.join(dir, e.name)) : e.name === 'route.ts' ? [path.relative(API, dir)] : []));
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const load = (route: string) => import(/* @vite-ignore */ path.join(API, route, 'route.ts')) as Promise<Record<Method, never>>;

let b: Bench;
let owner: string, nina: string, max: string, lukas: string, manuela: string, payroll: string;
let wishOf: Record<string, string>, entryOf: Record<string, string>, requestOf: Record<string, string>, awayOf: Record<string, string>, shiftOf: Record<string, string>, correctionOf: Record<string, string>;
let other: { org: string; user: string; project: string; entry: string; request: string; away: string; shift: string; correction: string; wish: string };
let addCorrection: (org: string, user: string) => Promise<string>;
const DAY = '2026-11-10';
const addWish = async (org: string, user: string) => (await b.db.query<{ id: string }>(`insert into zt_availability (org_id, user_id, kind, weekday) values ($1,$2,'no',3) returning id`, [org, user])).rows[0].id;

beforeAll(async () => {
  b = await createBench();
  await b.db.query(`update zt_orgs set settings = settings || '{"badWeather": true}'::jsonb where id = $1`, [b.orgId]);
  owner = await b.addUser('owner', 'Inge Chefin');
  nina = await b.addUser('manager', 'Nina Leitung');
  max = await b.addUser('manager', 'Max Leitung');
  lukas = await b.addUser('employee', 'Lukas Eigen', {}, nina);
  manuela = await b.addUser('employee', 'Manuela Fremd', {}, max);
  payroll = await b.addUser('payroll', 'Lena Lohn');
  const org = (await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('andere', 'Andere GmbH') returning id`)).rows[0].id;
  const one = async (sql: string, params: unknown[]) => (await b.db.query<{ id: string }>(sql, params)).rows[0].id;
  const user = await one(`insert into zt_users (org_id, email, name) values ($1, 'x@andere.at', 'Xaver Anders') returning id`, [org]);
  const wish = JSON.stringify({ date: '2026-12-29', start: '08:00', end: '12:00', breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null });
  addCorrection = (o, u) => one(`insert into zt_corrections (org_id, user_id, requested_by, action, change, date_from, date_to, reason) values ($1,$2,$2,'entry_create',$3,'2026-12-29','2026-12-29','vergessen') returning id`, [o, u, wish]);
  other = {
    org,
    user,
    project: await one(`insert into zt_projects (org_id, code, name) values ($1, 'X1', 'Fremdprojekt') returning id`, [org]),
    entry: await one(`insert into zt_time_entries (org_id, user_id, date, duration_minutes) values ($1,$2,$3,60) returning id`, [org, user, DAY]),
    request: await one(`insert into zt_absences (org_id, user_id, date_from, date_to, type) values ($1,$2,$3,$3,'vacation') returning id`, [org, user, DAY]),
    away: await one(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-12-18','2026-12-18','vacation','approved') returning id`, [org, user]),
    shift: await one(`insert into zt_shifts (org_id, user_id, date, start_time, end_time) values ($1,$2,'2027-01-11','09:00','13:00') returning id`, [org, user]),
    correction: await addCorrection(org, user),
    wish: await addWish(org, user),
  };
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_availability', 'zt_corrections', 'zt_payroll_reports', 'zt_shifts', 'zt_periods', 'zt_mail_log', 'zt_timers', 'zt_time_entries', 'zt_absences']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  [wishOf, entryOf, requestOf, awayOf, shiftOf, correctionOf] = [{}, {}, {}, {}, {}, {}];
  for (const u of [lukas, manuela, owner]) {
    entryOf[u] = await b.entry(u, DAY, '08:00', '16:00', 30);
    requestOf[u] = (await b.db.query<{ id: string }>(`insert into zt_absences (org_id, user_id, date_from, date_to, type) values ($1,$2,'2026-12-21','2026-12-21','vacation') returning id`, [b.orgId, u])).rows[0].id;
    awayOf[u] = (await b.db.query<{ id: string }>(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-12-18','2026-12-18','vacation','approved') returning id`, [b.orgId, u])).rows[0].id;
    shiftOf[u] = (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time) values ($1,$2,'2027-01-11','09:00','13:00') returning id`, [b.orgId, u])).rows[0].id;
    correctionOf[u] = await addCorrection(b.orgId, u);
    wishOf[u] = await addWish(b.orgId, u);
  }
});

const closedOctober = () => b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, approved_at, snapshot) select org_id, id, 2026, 10, 'approved', now(), '{}' from zt_users where id = any($1::uuid[]) on conflict do nothing`, [[lukas, manuela, owner, other.user]]);
const clocks = () => b.db.query(`insert into zt_timers (user_id, org_id, started_at) select id, org_id, '2026-11-10T08:00:00Z' from zt_users where id = any($1::uuid[]) on conflict do nothing`, [[lukas, manuela, owner, other.user]]);

/** Everything that can change, to show that a refused call left no trace. */
async function state(): Promise<string> {
  const out: unknown[] = [];
  for (const t of ['zt_availability', 'zt_shift_offers', 'zt_corrections', 'zt_payroll_reports', 'zt_time_entries', 'zt_absences', 'zt_periods', 'zt_shifts', 'zt_users', 'zt_timers', 'zt_mail_log', 'zt_pins', 'zt_notices', 'zt_notice_recipients']) out.push((await b.db.query(`select * from ${t} order by 1`)).rows);
  return JSON.stringify(out);
}
const shift = (userId: string, more: object = {}) => ({ action: 'upsert', shift: { userId, date: '2027-01-12', start: '08:00', end: '12:00', breakMinutes: 0, ...more } });

interface Call {
  name: string;
  route: string;
  method: Method;
  url?: (u: string) => string;
  params?: (u: string) => Record<string, string>;
  body?: (u: string) => unknown;
}
const CALLS: Call[] = [
  { name: 'read bookings', route: 'entries', method: 'GET', url: (u) => `/?from=2026-11-01&to=2026-11-30&userId=${u}` },
  { name: 'create a booking', route: 'entries', method: 'POST', body: (u) => ({ date: '2026-11-11', durationMinutes: 60, userId: u }) },
  { name: 'hours lost to the weather', route: 'admin/bad-weather', method: 'POST', body: (u) => ({ userIds: [u], date: '2026-11-11', minutes: null, reason: 'rain', projectId: null }) },
  { name: 'book a day for the crew', route: 'entries/crew', method: 'POST', body: (u) => ({ userIds: [u], date: '2026-11-11', parts: [{ type: 'work', start: '08:00', end: '16:00', location: 'office' }] }) },
  { name: 'book several days', route: 'entries/days', method: 'POST', body: (u) => ({ userId: u, location: 'office', days: [{ date: '2026-11-11', start: '08:00', end: '16:00', breakMinutes: 30 }] }) },
  { name: 'change a booking', route: 'entries/[id]', method: 'PATCH', params: (u) => ({ id: entryOf[u] ?? other.entry }), body: () => ({ note: 'neu' }) },
  { name: 'divide a booking', route: 'entries/[id]/split', method: 'POST', params: (u) => ({ id: entryOf[u] ?? other.entry }), body: () => ({ parts: [{ projectId: null, minutes: 30 }] }) },
  { name: 'delete a booking', route: 'entries/[id]', method: 'DELETE', params: (u) => ({ id: entryOf[u] ?? other.entry }) },
  { name: 'read absences', route: 'absences', method: 'GET', url: (u) => `/?from=2026-11-01&to=2026-12-31&userId=${u}` },
  { name: 'see what an absence costs', route: 'absences/preview', method: 'GET', url: (u) => `/?type=vacation&from=2026-11-12&to=2026-11-13&userId=${u}` },
  { name: 'enter an absence', route: 'absences', method: 'POST', body: (u) => ({ dateFrom: '2026-11-12', dateTo: '2026-11-12', type: 'sick', userId: u }) },
  { name: 'decide an absence', route: 'absences/[id]', method: 'PATCH', params: (u) => ({ id: requestOf[u] ?? other.request }), body: () => ({ status: 'approved' }) },
  { name: 'delete an absence', route: 'absences/[id]', method: 'DELETE', params: (u) => ({ id: awayOf[u] ?? other.away }) },
  { name: 'ask for a correction', route: 'corrections', method: 'POST', body: (u) => ({ action: 'entry_create', userId: u, reason: 'vergessen', entry: { date: '2026-10-06', start: '08:00', end: '12:00' } }) },
  { name: 'preview a correction', route: 'corrections/[id]', method: 'GET', params: (u) => ({ id: correctionOf[u] ?? other.correction }) },
  { name: 'take over a correction', route: 'corrections/[id]', method: 'PATCH', params: (u) => ({ id: correctionOf[u] ?? other.correction }), body: () => ({ decision: 'apply' }) },
  { name: 'turn down a correction', route: 'corrections/[id]', method: 'PATCH', params: (u) => ({ id: correctionOf[u] ?? other.correction }), body: () => ({ decision: 'reject', reason: 'nein' }) },
  { name: 'submit a month', route: 'periods', method: 'POST', body: (u) => ({ action: 'submit', year: 2026, month: 11, userId: u, note: 'Test' }) },
  { name: 'approve a month', route: 'periods', method: 'POST', body: (u) => ({ action: 'approve', gapsSeen: true, year: 2026, month: 11, userId: u }) },
  { name: 'remind of open days', route: 'periods', method: 'POST', body: (u) => ({ action: 'remind', year: 2026, month: 11, userId: u }) },
  { name: 'end a clock', route: 'admin/timer', method: 'POST', body: (u) => ({ action: 'stop', userId: u, startedAt: '2026-11-10T08:00:00.000Z', endedAt: '2026-11-10T16:00:00.000Z', reason: 'vergessen' }) },
  { name: 'give a PIN', route: 'pins', method: 'POST', body: (u) => ({ userIds: [u] }) },
  { name: 'remove a PIN', route: 'pins', method: 'DELETE', body: (u) => ({ userId: u }) },
  { name: 'preview reopening', route: 'periods', method: 'GET', url: (u) => `/?userId=${u}&year=2026&month=11` },
  { name: 'journal PDF', route: 'export/journal', method: 'GET', url: (u) => `/?year=2026&month=11&userId=${u}` },
  { name: 'monthly review', route: 'admin/review', method: 'GET', url: (u) => `/?year=2026&month=11&userId=${u}&ai=0` },
  { name: 'take over the plan', route: 'plan/adopt', method: 'POST', body: (u) => ({ from: '2026-11-01', to: '2026-11-30', userId: u }) },
  { name: 'plan a shift', route: 'admin/shifts', method: 'POST', body: (u) => shift(u) },
  { name: 'change a shift', route: 'admin/shifts', method: 'POST', body: (u) => shift(lukas, { id: shiftOf[u] ?? other.shift }) },
  { name: 'hand a shift over', route: 'admin/shifts', method: 'POST', body: (u) => shift(u, { id: shiftOf[lukas] }) },
  { name: 'enter when somebody cannot work', route: 'availability', method: 'POST', body: (u) => ({ userId: u, kind: 'no', weekday: 1, from: null, to: null, start: null, end: null }) },
  { name: 'remove such an entry', route: 'availability', method: 'DELETE', body: (u) => ({ id: wishOf[u] ?? other.wish }) },
  { name: 'write a notice', route: 'notices', method: 'POST', body: (u) => ({ id: randomUUID(), title: 'Info', body: 'Text', to: { kind: 'people', ids: [u] } }) },
  { name: 'look for a replacement', route: 'admin/shifts', method: 'POST', body: (u) => ({ action: 'candidates', id: shiftOf[u] ?? other.shift }) },
  { name: 'end the questions about a shift', route: 'admin/shifts', method: 'POST', body: (u) => ({ action: 'unask', id: shiftOf[u] ?? other.shift }) },
  { name: 'delete a shift', route: 'admin/shifts', method: 'POST', body: (u) => ({ action: 'delete', id: shiftOf[u] ?? other.shift }) },
];
async function run(c: Call, as: string, target: string) {
  await b.as(as);
  return b.call((await load(c.route))[c.method], { method: c.method, url: c.url?.(target), params: c.params?.(target), body: c.body?.(target) });
}

it('every API route has a decision', () => {
  expect(routeFiles().sort()).toEqual(Object.keys(ROUTES).sort());
  const covered = new Set(CALLS.map((c) => c.route));
  for (const [r, kind] of Object.entries(ROUTES)) if (kind === 'person') expect(covered, r).toContain(r);
});

describe('a person outside the team', () => {
  it.each(CALLS)('$name', async (c) => {
    if (c.name === 'end a clock') await clocks();
    if (c.name === 'ask for a correction') await closedOctober();
    const before = await state();
    for (const [who, target] of [['another team', manuela], ['the owner', owner], ['another company', other.user]]) {
      const r = await run(c, nina, target);
      // deleting a shift that is not there (any more) is no error, so for another company it only has to stay
      if (c.name === 'delete a shift' && target === other.user) continue;
      expect([403, 404], `${who}: ${r.status} ${JSON.stringify(r.body)}`).toContain(r.status);
    }
    // an employee never acts for a colleague, an owner never for another company
    if (c.name !== 'hand a shift over') expect([401, 403, 404]).toContain((await run(c, lukas, manuela)).status);
    if (c.name !== 'delete a shift') expect([403, 404]).toContain((await run(c, owner, other.user)).status);
    expect(await state()).toBe(before);
  });
});

describe('the own team and admins', () => {
  it.each(CALLS)('$name', async (c) => {
    if (c.name === 'approve a month') await b.db.query(`delete from zt_absences where org_id = $1`, [b.orgId]);
    if (c.name === 'end a clock') await clocks();
    if (c.name === 'ask for a correction') await closedOctober();
    const own = await run(c, nina, lukas);
    expect(own.status, JSON.stringify(own.body)).toBeLessThan(300);
    const admin = await run(c, owner, manuela);
    expect(admin.status, JSON.stringify(admin.body)).toBeLessThan(300);
  });
  it('payroll reads every journal and changes nothing', async () => {
    const by = (name: string) => CALLS.find((c) => c.name === name)!;
    expect((await run(by('journal PDF'), payroll, manuela)).status).toBe(200);
    for (const name of ['create a booking', 'delete an absence', 'approve a month', 'delete a shift']) expect([401, 403], name).toContain((await run(by(name), payroll, manuela)).status);
  });
});

describe('whole weeks and lists', () => {
  const shifts = async (body: unknown) => {
    await b.as(nina);
    return b.call((await load('admin/shifts')).POST, { body });
  };
  const status = async (u: string) => (await b.db.query<{ status: string }>(`select status from zt_shifts where id = $1`, [shiftOf[u]])).rows[0].status;

  it('publishing reaches only the own team, and only the own team gets mail', async () => {
    await b.db.query(`update zt_shifts set status = 'published' where id = $1`, [shiftOf[owner]]);
    const r = await shifts({ action: 'publish', monday: '2027-01-11', force: true });
    expect(r.body).toMatchObject({ published: 1 });
    expect(r.body.checks.map((c: { userId: string }) => c.userId)).toEqual([lukas]);
    expect([await status(lukas), await status(manuela)]).toEqual(['published', 'draft']);
    const { rows } = await b.db.query<{ to_email: string }>(`select to_email from zt_mail_log`);
    expect(rows).toEqual([{ to_email: (await b.user(lukas)).email }]);
  });
  it('checking and copying a week cover only the own team', async () => {
    expect((await shifts({ action: 'check', monday: '2027-01-11' })).body.checks.map((c: { userId: string }) => c.userId)).toEqual([lukas]);
    const copy = { action: 'copy', fromMonday: '2027-01-11', toMonday: '2027-01-18' };
    expect((await shifts({ ...copy, userIds: [manuela] })).body).toMatchObject({ copied: 0 });
    expect((await shifts(copy)).body).toMatchObject({ copied: 1 });
    expect((await b.db.query(`select user_id from zt_shifts where date >= '2027-01-18'`)).rows).toEqual([{ user_id: lukas }]);
  });
  it('the planner counts and shows only shifts of the people it lists', async () => {
    const plan = await weekPlan(b.db, await b.session(nina), '2027-01-11');
    expect(plan.shifts.map((x) => x.user_id)).toEqual([lukas]);
    expect((await weekPlan(b.db, await b.session(nina), '2027-01-18')).prevWeekCount).toBe(1);
    expect((await weekPlan(b.db, await b.session(owner), '2027-01-11')).shifts).toHaveLength(3);
  });
  it('the number of open approvals matches what the person can decide', async () => {
    expect(await waitingCount(b.db, await b.user(nina))).toBe(2);
    expect(await waitingCount(b.db, await b.user(owner))).toBe(6);
  });
  it('marking months as exported covers only the own team', async () => {
    const periods = (await b.db.query<{ id: string; approvedAt: string }>(`insert into zt_periods (org_id, user_id, year, month, status, approved_at) select org_id, id, 2026, 11, 'approved', now() from zt_users where id = any($1::uuid[]) returning id, approved_at as "approvedAt"`, [[lukas, manuela, other.user]])).rows;
    await b.as(nina);
    const r = await b.call((await load('periods')).POST, { body: { action: 'export', year: 2026, month: 11, periods } });
    expect(r.body).toEqual({ count: 1, skipped: 0 });
    expect((await b.db.query(`select user_id from zt_payroll_reports`)).rows).toEqual([{ user_id: lukas }]);
    await b.db.query(`delete from zt_periods where org_id = $1`, [other.org]);
  });
});

describe('references to another company', () => {
  it('projects', async () => {
    const calls: Array<[string, Method, unknown, Record<string, string>?]> = [
      ['entries', 'POST', { date: '2026-11-13', durationMinutes: 60, projectId: other.project }],
      ['entries/[id]', 'PATCH', { projectId: other.project }, { id: entryOf[owner] }],
      ['entries/[id]/split', 'POST', { parts: [{ projectId: other.project, minutes: 30 }] }, { id: entryOf[owner] }],
      ['timer', 'POST', { action: 'start', projectId: other.project }],
      ['admin/shifts', 'POST', shift(lukas, { projectId: other.project })],
    ];
    await b.as(owner);
    for (const [route, method, body, params] of calls) {
      const r = await b.call((await load(route))[method], { method, body, params });
      expect([r.status, r.body.error], route).toEqual([400, 'Projekt nicht gefunden.']);
    }
    const timer = (await load('timer')).POST;
    expect((await b.call(timer, { body: { action: 'start' } })).status).toBe(200);
    expect((await b.call(timer, { body: { action: 'update', projectId: other.project } })).status).toBe(400);
  });
  it('managers', async () => {
    const users = await load('admin/users');
    await b.as(owner);
    expect((await b.call(users.PATCH, { method: 'PATCH', body: { id: lukas, managerId: other.user } })).status).toBe(400);
    const employment = { weeklyMinutes: 2400, workDays: [1], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false };
    expect((await b.call(users.POST, { body: { email: 'neu@example.at', name: 'Neu', role: 'employee', managerId: other.user, employment, sendInvite: false, sendOnboarding: false } })).status).toBe(400);
    expect((await b.call(users.PATCH, { method: 'PATCH', body: { id: lukas, managerId: nina } })).status).toBe(200);
  });
  it('the own data export holds only records of the own company', async () => {
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, note) values ($1,$2,$3,999,'andere Firma')`, [other.org, lukas, DAY]);
    await b.as(lukas);
    const r = await b.call((await load('me/export')).GET, { url: '/?format=json' });
    expect(r.body.time_entries).toHaveLength(1);
    await b.db.query(`delete from zt_time_entries where note = 'andere Firma'`);
  });
});
