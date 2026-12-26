import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as departments from '@/app/api/admin/departments/route';
import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as users from '@/app/api/admin/users/route';
import * as onboarding from '@/app/api/onboarding/[token]/route';
import * as exportCosts from '@/app/api/export/costs/route';
import * as meExport from '@/app/api/me/export/route';
import { apiSession } from '@/lib/auth';
import { departmentsOf, laborCosts, listDepartments } from '@/lib/departments';
import { absenceCalendar } from '@/lib/team-absences';
import { sendOnboardingInvite } from '@/lib/onboarding';

let b: Bench;
let boss: string, nina: string, eva: string, tom: string;
const [MON, SUN] = ['2027-02-01', '2027-02-07'];
const save = (body: object) => b.call(departments.POST, { body });
const shift = (user: string, date: string, start: string, end: string, more: { status?: string; removed?: boolean } = {}) => b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, status, removed) values ($1,$2,$3,$4,$5,30,'office',$6,$7)`, [b.orgId, user, date, start, end, more.status ?? 'published', more.removed ?? false]);
const departmentOf = async (id: string) => (await b.user(id)).department_id;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-02-03T09:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Inge Chefin', { hourlyCost: 50 });
  nina = await b.addUser('manager', 'Nina Leitung');
  eva = await b.addUser('employee', 'Eva Frei', { hourlyCost: 20 }, nina);
  tom = await b.addUser('employee', 'Tom Voll', { hourlyCost: 30 }, nina);
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_departments', 'zt_shifts', 'zt_time_entries', 'zt_audit_log']) await b.db.query(`delete from ${t} where org_id = $1`, [b.orgId]);
  await b.as(boss);
});

describe('departments', () => {
  it('narrow the absences to one of them, for the people a manager sees', async () => {
    const kitchen = (await save({ name: 'Küche', costCenter: null, weeklyBudget: null, add: [eva] })).body.department.id as string;
    const office = (await save({ name: 'Büro', costCenter: null, weeklyBudget: null, add: [boss] })).body.department.id as string;
    for (const id of [eva, tom]) await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2027-02-02','2027-02-02','vacation','approved')`, [b.orgId, id]);
    await b.as(nina);
    const s = (await apiSession())!;
    const see = async (id?: string) => {
      const c = await absenceCalendar(b.db, s, 2027, 2, id);
      const { departments: shown, department } = departmentsOf(await listDepartments(b.db, b.orgId), c.everyone, id);
      return [c.rows.map((r) => r.user.name).sort(), c.absences.length, c.days[1].away, shown.map((d) => d.name), department];
    };
    const everybody = await see();
    expect(everybody.slice(1)).toEqual([2, 2, ['Küche'], null]);
    expect(await see(kitchen)).toEqual([['Eva Frei'], 1, 1, ['Küche'], kitchen]);
    // not among the people of this manager, and nonsense: as if nothing was chosen
    expect(await see(office)).toEqual(everybody);
    expect(await see('x')).toEqual(everybody);
    await b.db.query(`delete from zt_absences where org_id = $1`, [b.orgId]);
  });

  it('are created with people, changed and deleted; the people stay', async () => {
    const r = await save({ name: ' Küche ', costCenter: '100', weeklyBudget: 1500.5, add: [eva, tom] });
    expect([r.status, r.body.department]).toMatchObject([201, { name: 'Küche', costCenter: '100', weeklyBudget: 1500.5 }]);
    const { id } = r.body.department;
    expect([await departmentOf(eva), await departmentOf(tom)]).toEqual([id, id]);
    expect((await save({ id, name: 'Küche warm', costCenter: null, weeklyBudget: null, remove: [tom] })).body.department).toMatchObject({ name: 'Küche warm', costCenter: null, weeklyBudget: null });
    expect([await departmentOf(eva), await departmentOf(tom)]).toEqual([id, null]);
    expect((await b.call(departments.DELETE, { method: 'DELETE', body: { id } })).status).toBe(200);
    expect(await departmentOf(eva)).toBeNull();
    expect((await b.db.query<{ action: string }>(`select action from zt_audit_log order by id`)).rows.map((x) => x.action)).toEqual(['department.create', 'department.update', 'department.delete']);
  });
  it('a page opened earlier takes nobody out who has moved since', async () => {
    const a = (await save({ name: 'Küche', add: [eva] })).body.department.id;
    const c = (await save({ name: 'Service', add: [eva] })).body.department.id;
    await save({ id: a, name: 'Küche', remove: [eva] });
    expect(await departmentOf(eva)).toBe(c);
  });
  it('only what was changed is saved, so an older page undoes nothing', async () => {
    const { id } = (await save({ name: 'Küche', costCenter: '100', weeklyBudget: 1000 })).body.department;
    await save({ id, weeklyBudget: 2500 });
    expect((await save({ id, add: [eva] })).body.department).toMatchObject({ name: 'Küche', costCenter: '100', weeklyBudget: 2500 });
    expect((await save({ id, costCenter: null, weeklyBudget: null })).body.department).toMatchObject({ costCenter: null, weeklyBudget: null });
    expect((await save({ costCenter: '1' })).status).toBe(400);
  });
  it('the log says who was moved', async () => {
    const { id } = (await save({ name: 'Küche', add: [eva] })).body.department;
    await save({ id, remove: [eva] });
    expect((await b.db.query<{ after: object }>(`select after from zt_audit_log order by id`)).rows.map((r) => r.after)).toMatchObject([{ people_added: ['Eva Frei'] }, { people_removed: ['Eva Frei'] }]);
  });
  it('two changes at the same time are told apart from a fault', async () => {
    for (let i = 0; i < 5; i++) {
      const [x, y] = [(await save({ name: `A${i}` })).body.department.id, (await save({ name: `B${i}` })).body.department.id];
      expect((await Promise.all([save({ id: x, name: `Neu${i}` }), save({ id: y, name: `neu${i}` })])).map((r) => r.status).sort()).toEqual([200, 409]);
      const [put] = await Promise.all([b.call(users.PATCH, { method: 'PATCH', body: { id: eva, departmentId: x } }), b.call(departments.DELETE, { method: 'DELETE', body: { id: x } })]);
      expect([200, 400, 409]).toContain(put.status);
      expect(await departmentOf(eva)).toBeNull();
    }
  });
  it('have a name of their own in the company', async () => {
    await save({ name: 'Küche' });
    expect(await save({ name: 'küche' })).toMatchObject({ status: 409, body: { error: 'Die Abteilung „küche“ gibt es schon.' } });
    const { id } = (await save({ name: 'Service' })).body.department;
    expect((await save({ id, name: 'KÜCHE' })).status).toBe(409);
    expect((await save({ id, name: 'SERVICE' })).status).toBe(200);
    expect((await listDepartments(b.db, b.orgId)).map((d) => d.name)).toEqual(['Küche', 'SERVICE']);
  });
  it('of another company are out of reach, and so are its people', async () => {
    const org = (await b.db.query<{ id: string }>(`insert into zt_orgs (slug, name) values ('andere', 'Andere') returning id`)).rows[0].id;
    const id = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1, 'Fremd') returning id`, [org])).rows[0].id;
    const stranger = (await b.db.query<{ id: string }>(`insert into zt_users (org_id, email, name, role) values ($1, 'x@andere.at', 'Fremde', 'employee') returning id`, [org])).rows[0].id;
    expect((await save({ id, name: 'Meins' })).status).toBe(404);
    await b.call(departments.DELETE, { method: 'DELETE', body: { id } });
    await save({ name: 'Küche', add: [stranger] });
    expect(await departmentOf(stranger)).toBeNull();
    expect((await b.call(users.PATCH, { method: 'PATCH', body: { id: eva, departmentId: id } })).body.error).toBe('Abteilung nicht gefunden.');
    expect((await listDepartments(b.db, org)).map((d) => d.name)).toEqual(['Fremd']);
  });
  it('are changed and their costs are read by admins only', async () => {
    for (const id of [nina, eva]) {
      await b.as(id);
      expect([401, 403]).toContain((await save({ name: 'Küche' })).status);
      expect([401, 403]).toContain((await b.call(exportCosts.GET, { url: `/?from=${MON}&to=${SUN}` })).status);
    }
  });
  it('the form of a person sets it, a form without the field leaves it, and people read it in their own data', async () => {
    const { id } = (await save({ name: 'Küche' })).body.department;
    await b.call(users.PATCH, { method: 'PATCH', body: { id: eva, departmentId: id } });
    await b.call(users.PATCH, { method: 'PATCH', body: { id: eva, name: 'Eva Frei' } });
    expect(await departmentOf(eva)).toBe(id);
    await b.as(eva);
    expect((await b.call(meExport.GET, { url: '/?format=json' })).body.profile.department).toBe('Küche');
  });
});

describe('labour costs', () => {
  const costs = async (from = MON, to = SUN) => laborCosts(b.db, await b.org(), from, to, '2027-02-03');
  it('hold bookings and the plan of managers, drafts included, against the budget', async () => {
    await save({ name: 'Küche', weeklyBudget: 400, add: [eva] });
    await shift(eva, '2027-02-01', '08:00', '16:30');
    await b.entry(eva, '2027-02-01', '08:00', '17:30', 30);
    await shift(eva, '2027-02-02', '08:00', '16:30'); // nothing booked
    await shift(eva, '2027-02-04', '08:00', '16:30', { status: 'draft' });
    await shift(eva, '2027-02-05', '08:00', '16:30', { removed: true });
    await shift(tom, '2027-02-04', '22:00', '06:30');
    const r = await costs();
    expect(r.rows).toMatchObject([
      { department: { name: 'Küche' }, budget: 400, status: 'ok', plan: { minutes: 1440, cost: 480 }, planned: { cost: 320 }, actual: { minutes: 540, cost: 180 }, forecast: { cost: 340 }, unbooked: 480 },
      { department: null, budget: null, people: [{ name: 'Tom Voll', forecast: { cost: 240 } }] },
    ]);
    expect(r.total).toMatchObject({ forecast: { cost: 580 }, budget: null });
  });
  it('count work, not on-call time, and travel as the company decided', async () => {
    const book = (type: string, date: string) => b.db.query(`insert into zt_time_entries (org_id, user_id, date, duration_minutes, type, source) values ($1,$2,$3,60,$4,'manual')`, [b.orgId, eva, date, type]);
    for (const type of ['work', 'travel', 'oncall']) await book(type, MON);
    expect((await costs()).total.actual.minutes).toBe(120);
    await b.db.query(`update zt_orgs set settings = settings || '{"travelCountsAsWork":false}'::jsonb where id = $1`, [b.orgId]);
    expect((await costs()).total.actual.minutes).toBe(60);
    await b.db.query(`update zt_orgs set settings = settings - 'travelCountsAsWork' where id = $1`, [b.orgId]);
  });
  it('hold no shifts of people who are no longer in the planner', async () => {
    await shift(tom, '2027-02-05', '08:00', '16:30');
    const own = (await b.user(tom)).employment;
    for (const change of [`active = false`, `employment = employment || '{"recordsTime":false}'::jsonb`, `role = 'payroll'`]) {
      await b.db.query(`update zt_users set ${change} where id = $1`, [tom]);
      expect((await costs()).total.forecast.minutes, change).toBe(0);
      await b.db.query(`update zt_users set active = true, role = 'employee', employment = $2 where id = $1`, [tom, JSON.stringify(own)]);
    }
    expect((await costs()).total.forecast.minutes).toBe(480);
  });
  it('take off the automatic break as the month does', async () => {
    const set = (on: boolean) => b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ fixedBreakAgreement: on, autoBreakDeduction: on })]);
    await b.entry(eva, MON, '08:00', '16:30', 0);
    await b.entry(tom, MON, '08:00', '12:00', 0);
    await b.entry(tom, MON, '12:00', '16:30', 0);
    expect((await costs()).total.actual.minutes).toBe(1020);
    await set(true);
    expect((await costs()).total.actual.minutes).toBe(960);
    await set(false);
  });
  it('a night shift goes on after midnight, and is missed only when it is over', async () => {
    await shift(eva, '2027-02-02', '22:00', '06:30');
    await shift(tom, '2027-02-02', '18:00', '02:00');
    await b.db.query(`insert into zt_timers (user_id, org_id, started_at, type, location) values ($1,$2,'2027-02-02T17:00:00Z','work','office')`, [tom, b.orgId]);
    vi.setSystemTime('2027-02-03T03:00:00Z');
    expect((await costs()).total).toMatchObject({ forecast: { minutes: 930 }, unbooked: 0 });
    await b.db.query(`delete from zt_timers`);
    vi.setSystemTime('2027-02-03T09:00:00Z');
    expect((await costs()).total).toMatchObject({ forecast: { minutes: 0 }, unbooked: 930 });
  });
  it('shifts on approved days off do not count, half days and open requests do', async () => {
    const off = (user: string, day: string, status: string, half = false) => b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status, half_day) values ($1,$2,'sick',$3,$3,$4,$5)`, [b.orgId, user, day, status, half]);
    for (const d of ['2027-02-02', '2027-02-04', '2027-02-05']) await shift(eva, d, '08:00', '16:30');
    await shift(tom, '2027-02-04', '08:00', '16:30');
    await off(eva, '2027-02-02', 'approved');
    await off(eva, '2027-02-04', 'approved');
    await off(eva, '2027-02-05', 'requested');
    await off(tom, '2027-02-04', 'approved', true);
    expect((await costs()).total).toMatchObject({ away: 960, unbooked: 0, forecast: { minutes: 960 }, plannedUntil: '2027-02-05' });
    await b.db.query(`delete from zt_absences where org_id = $1`, [b.orgId]);
  });
  it('past days hold the plan people knew, not drafts nobody saw', async () => {
    await shift(eva, '2027-02-01', '08:00', '16:30', { status: 'draft' });
    await shift(tom, '2027-02-01', '08:00', '12:30');
    await b.db.query(`update zt_shifts set status = 'draft', published = $2, date = '2027-02-05' where user_id = $1`, [tom, JSON.stringify({ userId: tom, date: '2027-02-01', start: '08:00', end: '12:30', breakMinutes: 30, location: 'office', projectId: null, note: null })]);
    expect((await costs()).total).toMatchObject({ planned: { minutes: 0 }, unbooked: 0, forecast: { minutes: 240 } });
    await b.db.query(`update zt_shifts set date = '2027-02-01', end_time = '18:30' where user_id = $1`, [tom]);
    expect((await costs()).total).toMatchObject({ planned: { minutes: 240 }, unbooked: 240 });
  });
  it('one half of a split shift that nobody booked is missing', async () => {
    await shift(eva, '2027-02-01', '11:00', '14:30');
    await shift(eva, '2027-02-01', '18:00', '22:30');
    await b.entry(eva, '2027-02-01', '11:00', '14:00', 0);
    expect((await costs()).total.unbooked).toBe(240);
  });
  it('of somebody anonymised hold bookings that are left, but no shifts', async () => {
    const udo = await b.addUser('employee', 'Udo Weg');
    await shift(udo, '2027-02-01', '08:00', '16:30');
    await b.db.query(`update zt_users set deleted_at = now(), active = false, employment = '{}' where id = $1`, [udo]);
    expect(await costs()).toMatchObject({ rows: [], unrated: [] });
    await b.entry(udo, '2027-02-01', '08:00', '12:00', 0);
    expect((await costs()).unrated).toEqual([{ id: udo, name: 'Udo Weg', gone: true }]);
  });
  it('people who have left stay in the past', async () => {
    await b.entry(tom, MON, '08:00', '12:00', 0);
    await b.db.query(`update zt_users set active = false where id = $1`, [tom]);
    expect((await costs()).total.actual.cost).toBe(120);
    await b.db.query(`update zt_users set active = true where id = $1`, [tom]);
  });
  it('are there for Excel, and a name is no formula', async () => {
    await save({ name: '=Küche;1', costCenter: '100', weeklyBudget: 700, add: [eva] });
    await b.entry(eva, MON, '08:00', '12:00', 0);
    const r = await b.call(exportCosts.GET, { url: `/?from=${MON}&to=${SUN}` });
    const text = await r.res.text();
    expect(text).toContain(`"'=Küche;1";100;Eva Frei;0,00;0,00;0,00;0,00;4,00;80,00;4,00;80,00;`);
    expect(text).toContain('Gesamt;;;0,00;0,00;0,00;0,00;4,00;80,00;4,00;80,00;700,00');
    expect((await b.call(exportCosts.GET, { url: `/?from=${MON}&to=2029-02-07` })).status).toBe(400);
  });
});

it('the questionnaire does not show what somebody costs', async () => {
  const { link } = await sendOnboardingInvite(b.db, await b.org(), await b.user(eva), { id: boss, email: 'chefin@example.at', ip: null });
  await b.db.query(`update zt_onboarding set expires_at = '2099-01-01' where user_id = $1`, [eva]); // the clock of this file runs ahead
  await b.as(null);
  const r = await b.call(onboarding.GET, { params: { token: link.split('/').at(-1)! } });
  expect(r.status).toBe(200);
  expect(r.body.user.employment).toHaveProperty('weeklyMinutes');
  expect(JSON.stringify(r.body)).not.toContain('hourlyCost');
});

it('who stands in is looked for in the own department first', async () => {
  const [ada, ida, udo] = [await b.addUser('employee', 'Ada Ohne', {}, nina), await b.addUser('employee', 'Ida Erste', {}, nina), await b.addUser('employee', 'Udo Zweiter', {}, nina)];
  await save({ name: 'Küche', add: [eva, udo] });
  await save({ name: 'Service', add: [ida] });
  await shift(eva, '2027-02-04', '08:00', '16:30');
  const { id } = (await b.db.query<{ id: string }>(`select id from zt_shifts`)).rows[0];
  const list = (await b.call(shiftsApi.POST, { body: { action: 'candidates', id } })).body.candidates.filter((c: { userId: string }) => [ada, ida, udo].includes(c.userId));
  expect(list.map((c: { name: string; otherDepartment: string | null }) => [c.name, c.otherDepartment])).toEqual([['Udo Zweiter', null], ['Ada Ohne', null], ['Ida Erste', 'Service']]);
});
