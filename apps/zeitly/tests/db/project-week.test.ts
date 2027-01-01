import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as projects from '@/app/api/admin/projects/route';
import { projectWeek } from '@/lib/project-week';
import { staffingAhead } from '@/lib/staffing';

/** The week by object: is somebody there on each day it is sold for? */
let b: Bench;
let owner: string, lead: string, ayse: string, ionela: string;
const ids: Record<string, string> = {};
const MONDAY = '2027-01-11';
const shift = (user: string | null, date: string, start: string, end: string, project: string, status = 'published') =>
  b.db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, status, created_by) values ($1,$2,$3,$4,$5,0,'field',$6,$7,$8)`, [b.orgId, user, date, start, end, ids[project], status, owner]);
const away = (user: string, from: string, to: string, more = '') => b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status${more ? ', ' + more.split('=')[0] : ''}) values ($1,$2,'sick',$3,$4,'approved'${more ? ', ' + more.split('=')[1] : ''})`, [b.orgId, user, from, to]);
const week = async (who = owner) => projectWeek(b.db, await b.session(who), MONDAY);
const brief = (r: Awaited<ReturnType<typeof week>>['rows'][number]) => Object.values(r.days).flat().map((x) => `${x.date.slice(8)} ${x.start} ${x.name ?? '–'} ${x.state}`);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-08T09:00:00Z') });
  b = await createBench();
  owner = await b.addUser('owner', 'Dragana Chefin');
  lead = await b.addUser('manager', 'Marija Leitung');
  ayse = await b.addUser('employee', 'Ayse Frueh', { startDate: '2026-01-01' }, lead);
  ionela = await b.addUser('employee', 'Ionela Spaet', { startDate: '2026-01-01' });
  await b.as(owner);
  for (const [code, more] of [['SCHULE', { plannedMinutes: 6000 }], ['ARZT', {}], ['LEER', { plannedMinutes: 780 }], ['ALT', { active: false, plannedMinutes: 600 }], ['RUHIG', {}]] as const)
    ids[code] = (await b.call(projects.POST, { body: { code, name: `Objekt ${code}`, customer: 'Gemeinde', ...more } })).body.project.id;
  await shift(ionela, '2027-01-11', '17:00', '22:00', 'SCHULE');
  await shift(ionela, '2027-01-12', '17:00', '22:00', 'SCHULE', 'draft');
  await shift(ionela, '2027-01-13', '17:00', '22:00', 'SCHULE');
  await shift(ayse, '2027-01-11', '05:00', '08:00', 'SCHULE');
  await shift(null, '2027-01-14', '17:00', '22:00', 'SCHULE', 'draft');
  await shift(ayse, '2027-01-12', '05:00', '07:00', 'ARZT');
  await shift(ayse, '2027-01-18', '05:00', '07:00', 'ARZT');
  await away(ionela, '2027-01-11', '2027-01-11');
  await away(ionela, '2027-01-13', '2027-01-13', 'half_day=true');
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});

it('shows for each object who is there, and where nobody is', async () => {
  const { rows, gaps } = await week();
  expect(rows.map((r) => r.code)).toEqual(['ARZT', 'LEER', 'SCHULE']); // closed ones and those with neither plan nor hours are left out
  const school = rows[2];
  expect(brief(school)).toEqual(['11 05:00 Ayse Frueh set', '11 17:00 Ionela Spaet away', '12 17:00 Ionela Spaet draft', '13 17:00 Ionela Spaet set', '14 17:00 – open']);
  expect(school).toMatchObject({ minutes: 13 * 60, gaps: 2, perWeek: 1380, empty: false }); // 100 hours a month are 23 a week
  expect(rows[1]).toMatchObject({ minutes: 0, gaps: 0, perWeek: 180, empty: true });
  expect(rows[0]).toMatchObject({ minutes: 120, perWeek: null, empty: false });
  expect(gaps).toBe(2);
  // why somebody is away is nothing for this page
  expect(JSON.stringify(rows)).not.toMatch(/sick|krank/i);
});

it('who leads a team sees the objects of the own people and no empty ones, as others may be there', async () => {
  const { rows } = await week(lead);
  expect(rows.map((r) => [r.code, brief(r)])).toEqual([
    ['ARZT', ['12 05:00 Ayse Frueh set']],
    ['SCHULE', ['11 05:00 Ayse Frueh set', '14 17:00 – open']], // without departments everybody who leads may fill it
  ]);
});

it('after the last day of work nobody comes any more', async () => {
  await b.db.query(`update zt_users set employment = employment || '{"endDate":"2027-01-11"}' where id = $1`, [ayse]);
  expect((await week()).rows[0]).toMatchObject({ code: 'ARZT', gaps: 1, minutes: 0 });
  await b.db.query(`update zt_users set employment = employment - 'endDate' where id = $1`, [ayse]);
});

it('a week that is over names who was there and looks for nobody', async () => {
  const gone = await b.addUser('employee', 'Goran Weg', { startDate: '2026-01-01', endDate: '2027-01-15' });
  const back = await b.addUser('employee', 'Bea Wieder', { startDate: '2027-01-19', stays: [{ startDate: '2026-01-01', endDate: '2027-01-14' }] });
  await shift(gone, '2027-01-12', '08:00', '10:00', 'RUHIG');
  await shift(back, '2027-01-12', '08:00', '10:00', 'RUHIG');
  await b.db.query(`update zt_users set active = false where id = $1`, [gone]);
  vi.setSystemTime('2027-01-20T09:00:00Z');
  const { rows, gaps } = await week();
  expect(gaps).toBe(0);
  const quiet = rows.find((r) => r.code === 'RUHIG')!;
  expect(quiet).toMatchObject({ minutes: 240 });
  expect(brief(quiet)).toEqual(['12 08:00 Bea Wieder set', '12 08:00 Goran Weg set']);
  const school = Object.values(rows.find((r) => r.code === 'SCHULE')!.days).flat();
  expect(school.filter((x) => x.state === 'away' || x.state === 'open').map((x) => x.replace)).toEqual([false, false]);
  // nobody is looked for, but they were not filled either
  expect((await week()).unfilled).toBe(2);
  expect((await week(lead)).unfilled).toBe(1);
  vi.setSystemTime('2027-01-08T09:00:00Z');
});

it('somebody of another team at the own customer is there as well, without being the own to replace', async () => {
  const dept = (await b.db.query<{ id: string }>(`insert into zt_departments (org_id, name) values ($1,'Objekte') returning id`, [b.orgId])).rows[0].id;
  await b.db.query(`update zt_users set department_id = $2 where id = $1`, [ayse, dept]);
  await b.db.query(`update zt_orgs set settings = settings || $2::jsonb where id = $1`, [b.orgId, JSON.stringify({ places: { list: ['office', 'site:Schule'], standard: 'office', former: [], departments: { 'site:Schule': dept } } })]);
  const id = (await b.db.query<{ id: string }>(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, status) values ($1,$2,'2027-01-15','17:00','22:00',0,'site:Schule',$3,'published') returning id`, [b.orgId, ionela, ids.SCHULE])).rows[0].id;
  const at = async () => Object.values((await week(lead)).rows.find((r) => r.code === 'SCHULE')!.days).flat().find((x) => x.id === id);
  expect(await at()).toMatchObject({ name: 'Ionela Spaet', state: 'set' });
  await away(ionela, '2027-01-15', '2027-01-15');
  expect(await at()).toMatchObject({ state: 'away', replace: false });
  await b.db.query(`delete from zt_absences where user_id = $1 and date_from = '2027-01-15'`, [ionela]);
  // given to somebody of the own team, not yet published: once, as it is planned now
  const ofSchool = async () => Object.values((await week(lead)).rows.find((r) => r.code === 'SCHULE')!.days).flat().filter((x) => x.id === id);
  const published = { userId: ionela, date: '2027-01-15', start: '17:00', end: '22:00', breakMinutes: 0, location: 'site:Schule', projectId: ids.SCHULE, note: null };
  await b.db.query(`update zt_shifts set user_id = $2, status = 'draft', published = $3 where id = $1`, [id, ayse, JSON.stringify(published)]);
  expect(await ofSchool()).toMatchObject([{ name: 'Ayse Frueh', state: 'draft' }]);
  await b.db.query(`update zt_shifts set user_id = $2, status = 'published', published = null where id = $1`, [id, ionela]);
  // who has left since was there
  await b.db.query(`update zt_users set active = false where id = $1`, [ionela]);
  expect(await ofSchool()).toHaveLength(0);
  vi.setSystemTime('2027-01-20T09:00:00Z');
  expect(await ofSchool()).toMatchObject([{ name: 'Ionela Spaet', state: 'set' }]);
  vi.setSystemTime('2027-01-08T09:00:00Z');
  await b.db.query(`update zt_users set active = true where id = $1`, [ionela]);
});

it('says where fewer are planned than the object needs, also where nobody is planned yet', async () => {
  const rule = (code: string, days: number[], start: string, end: string, people = 1) => ({ id: randomUUID(), departmentId: null, projectId: ids[code], days, holidays: false, start, end, people });
  await b.db.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('staffing', $2::jsonb) where id = $1`, [b.orgId, JSON.stringify([rule('RUHIG', [3], '08:00', '12:00'), rule('SCHULE', [1, 4], '17:00', '22:00', 2)])]);
  const { rows, short } = await week();
  const of = (code: string) => Object.values(rows.find((r) => r.code === code)!.short).flat().map((g) => `${g.date.slice(8)} ${g.start}-${g.end} ${g.missing}`);
  expect(of('RUHIG')).toEqual(['13 08:00-12:00 1']);
  expect(rows.find((r) => r.code === 'RUHIG')!.empty).toBe(false);
  expect(of('SCHULE')).toEqual(['11 17:00-22:00 1', '14 17:00-22:00 1']);
  expect(short).toBe(3);
  // what is over needs nobody any more
  vi.setSystemTime(new Date('2027-01-14T09:00:00Z'));
  expect((await week()).short).toBe(1);
  const ahead = await staffingAhead(b.db, await b.session(owner), 7);
  expect(ahead.map((x) => [x.place, x.dates])).toEqual([['Objekt SCHULE', ['2027-01-14', '2027-01-18']], ['Objekt RUHIG', ['2027-01-20']]]);
  vi.setSystemTime(new Date('2027-01-08T09:00:00Z'));
});
