/** The list for the next season: whoever was there before comes back with it, and keeps what was. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as route from '@/app/api/admin/users/import/route';
import * as periods from '@/app/api/periods/route';
import type { StaffRow } from '@/lib/staff-import';

let b: Bench;
let boss: string;
const WINTER = { startDate: '2026-12-05', trackingStart: '2026-12-05', endDate: '2027-04-11', weeklyMinutes: 2880, workDays: [1, 2, 3, 4, 5, 6], vacationDaysPerYear: 30, openingBalanceMinutes: 60 };
const post = async (body: object) => {
  const r = await b.call(route.POST, { body });
  expect([r.status, r.body.error]).toEqual([200, undefined]);
  return r.body;
};
const list = async (text: string, more: object = {}) => {
  const t = await post({ text });
  return (await post({ table: t.table, columns: t.columns, skip: t.skip, ...more })) as { rows: StaffRow[]; created: number; returned: number; ids: string[] };
};
const approve = async (id: string, upTo = 4) => {
  for (const [year, month] of [[2026, 12], [2027, 1], [2027, 2], [2027, 3], [2027, 4]].slice(0, upTo + 1)) {
    const r = await b.call(periods.POST, { body: { action: 'approve', gapsSeen: true, userId: id, year, month, force: true, note: 'geprüft' } });
    expect([r.status, r.body.error]).toEqual([200, undefined]);
  }
};
/** Somebody of last winter. */
const former = async (name: string, more: object = {}, released = true) => {
  const id = await b.addUser('employee', name, { ...WINTER, ...more });
  await b.db.query(`update zt_users set active = false, personnel_no = null, created_at = '2026-12-05' where id = $1`, [id]);
  if (released) await approve(id);
  return id;
};
const emp = async (id: string) => (await b.user(id)).employment!;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-11-20T08:00:00Z') });
  b = await createBench();
  boss = await b.addUser('owner', 'Georg Thaler');
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`delete from zt_users where id <> $1`, [boss]);
  await b.as(boss);
});

it('whoever was there last season begins again with the contract of then, and the others are new', async () => {
  const bence = await former('Bence Kovács');
  const text = 'Name;Beginn;Saisonende\nBence Kovács;4.12.2027;9.4.2028\nMia Neu;4.12.2027;9.4.2028';
  const seen = await list(text);
  expect(seen.rows.map((r) => [r.name, r.state, r.userId, r.left, r.weeklyMinutes, r.workDays.length, r.vacationDays, r.fixedTerm])).toEqual([
    ['Bence Kovács', 'back', bence, '2027-04-11', 2880, 6, 30, '2028-04-09'],
    ['Mia Neu', 'new', undefined, undefined, 2400, 5, 25, '2028-04-09'],
  ]);
  expect((await b.user(bence)).active).toBe(false);
  const done = await list(text, { dryRun: false, leaveAtTerm: true });
  expect([done.created, done.returned, done.ids.length]).toEqual([1, 1, 1]);
  expect((await b.user(bence)).active).toBe(true);
  expect(await emp(bence)).toMatchObject({ startDate: '2027-12-04', trackingStart: '2027-12-04', endDate: '2028-04-09', weeklyMinutes: 2880, workDays: WINTER.workDays, vacationDaysPerYear: 30, openingBalanceMinutes: 0 });
  expect((await emp(bence)).stays).toEqual([expect.objectContaining({ startDate: '2026-12-05', endDate: '2027-04-11', openingBalanceMinutes: 60 })]);
  const dates = (await b.db.query<{ kind: string; due: string }>(`select kind, due::text from zt_contract_dates where user_id = $1 and done_at is null`, [bence])).rows;
  expect(dates).toEqual([{ kind: 'fixed_term', due: '2028-04-09' }]);
  // the same list once more changes nothing
  expect((await list(text)).rows.map((r) => r.state)).toEqual(['exists', 'exists']);
});

it('takes the hours, the days and the vacation from the list where it has them', async () => {
  const [a, c, d] = [await former('Anna Alt'), await former('Cora Kurz'), await former('Dora Tage')];
  await list('Name;Beginn;Std/Woche;Arbeitstage;Urlaubstage\nAnna Alt;4.12.2027;24;Mo-Do;20\nCora Kurz;4.12.2027;30;;\nDora Tage;4.12.2027;;Dienstplan;', { dryRun: false });
  expect(await emp(a)).toMatchObject({ weeklyMinutes: 1440, workDays: [1, 2, 3, 4], vacationDaysPerYear: 20 });
  expect(await emp(c)).toMatchObject({ weeklyMinutes: 1800, workDays: WINTER.workDays, vacationDaysPerYear: 30 });
  expect(await emp(d)).toMatchObject({ weeklyMinutes: 2880, targetMode: 'plan', vacationDaysPerYear: 30 });
});

it('says what is in the way, and the rest of the list goes on', async () => {
  const [open, fine] = [await former('Olga Offen', {}, false), await former('Fritz Fertig')];
  const text = 'Name;Beginn\nOlga Offen;4.12.2027\nFritz Fertig;4.12.2027\nMia Neu;4.12.2027';
  const seen = await list(text);
  expect(seen.rows.map((r) => r.state)).toEqual(['error', 'back', 'new']);
  expect(seen.rows[0].error).toMatch(/^Austritt am 11\.4\.2027, der neue Eintritt geht noch nicht: .*freigeben/);
  const done = await list(text, { dryRun: false });
  expect([done.created, done.returned, done.rows[0].state]).toEqual([1, 1, 'error']);
  expect([(await b.user(open)).active, (await b.user(fine)).active]).toEqual([false, true]);
});

it('keeps the length of each day, and leads those who are new', async () => {
  const pattern = { 1: 540, 2: 540, 3: 540, 4: 540, 5: 240 };
  const id = await former('Lutz Lang', { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], dailyPattern: pattern });
  await b.db.query(`update zt_orgs set settings = settings || '{"rules":{"defaultDayHours":{"1":510,"2":510,"3":510,"4":510,"5":360}}}'::jsonb where id = $1`, [b.orgId]);
  const r = await list('Name;Beginn;Std/Woche;Vorgesetzter\nLutz Lang;4.12.2027;40;\nMia Neu;4.12.2027;40;Lutz Lang', { dryRun: false });
  await b.db.query(`update zt_orgs set settings = settings - 'rules' where id = $1`, [b.orgId]);
  expect((await emp(id)).dailyPattern).toEqual(pattern);
  expect((await b.user(r.ids[0])).manager_id).toBe(id);
});

it('nobody comes back by mistake', async () => {
  const id = await former('Bence Kovács');
  // the first day of then, no day at all, or left out of the list
  for (const text of ['Name;Eintritt\nBence Kovács;5.12.2026', 'Name;Std\nBence Kovács;48']) expect((await list(text)).rows[0]).toMatchObject({ state: 'error', error: expect.stringContaining('deaktiviert') });
  const t = await post({ text: 'Name;Beginn\nBence Kovács;4.12.2027\nMia Neu;4.12.2027' });
  await post({ table: t.table, columns: t.columns, skip: [0], dryRun: false });
  expect((await b.user(id)).active).toBe(false);
  // two of that name, and one person twice in the list
  await former('Bence Kovács');
  expect((await list('Name;Beginn\nBence Kovács;4.12.2027')).rows[0]).toMatchObject({ state: 'error', error: expect.stringContaining('gibt es schon') });
  await former('Ida Doppelt');
  expect((await list('Name;Beginn\nIda Doppelt;4.12.2027\nIda Doppelt;5.12.2027')).rows.map((r) => r.state)).toEqual(['back', 'error']);
});

it('finds them by address and number too', async () => {
  const [m, n] = [await former('Maria Mail'), await former('Nora Nummer')];
  await b.db.query(`update zt_users set email = 'maria@almblick.at' where id = $1`, [m]);
  await b.db.query(`update zt_users set personnel_no = '17' where id = $1`, [n]);
  const r = await list('Nr;Name;E-Mail;Beginn\n;Maria Mail;maria@almblick.at;4.12.2027\n17;Nora Nummer;;4.12.2027', { dryRun: false });
  expect(r.rows.map((x) => x.state)).toEqual(['back', 'back']);
  expect([(await emp(m)).startDate, (await emp(n)).startDate]).toEqual(['2027-12-04', '2027-12-04']);
});

it('points out somebody of the same name who has another address', async () => {
  const id = await former('Tina Tausch');
  await b.db.query(`update zt_users set email = 'tina.alt@almblick.at' where id = $1`, [id]);
  const [row] = (await list('Name;E-Mail;Beginn\nTina Tausch;tina.neu@almblick.at;4.12.2027')).rows;
  expect(row.state).toBe('new');
  expect(row.datesLeftOut).toEqual(['Tina Tausch war mit tina.alt@almblick.at bis 11.4.2027 schon da. Ist es dieselbe Person, lass die Zeile weg und trag dort den Wiedereintritt ein']);
});

it('knows where somebody works by „Einsatzbereich“ as well', async () => {
  for (const head of ['Einsatzbereich', 'Arbeitsbereich', 'Bereich']) expect((await post({ text: `Name;${head}\nMia Neu;Verleih\nIvo Neu;Werkstatt` })).columns.department).toBe(1);
  // the head of an area is a person
  expect((await post({ text: 'Name;Bereichsleitung\nMia Neu;Eva Chefin\nIvo Neu;Eva Chefin' })).columns.department ?? null).toBe(null);
});
