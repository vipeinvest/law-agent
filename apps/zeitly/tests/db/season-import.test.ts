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

it('flags of the last contract end where the list speaks of another one, and are named where they stay', async () => {
  const one = async (name: string, flags: object, head: string, cells: string) => {
    const id = await former(name, flags);
    const r = await list(`Name;Beginn;${head}\n${name};4.12.2027;${cells}`, { dryRun: false });
    expect(r.rows[0].state, `${name}: ${r.rows[0].error}`).toBe('back');
    return { emp: await emp(id), row: r.rows[0] };
  };
  const free = { freelance: true, weeklyMinutes: 600, vacationDaysPerYear: 0 };
  expect((await one('Fred Frei', free, 'Std;Arbeitstage;Urlaubstage', '40;Mo-Fr;25')).emp).toMatchObject({ weeklyMinutes: 2400, vacationDaysPerYear: 25 });
  expect((await one('Fanny Frei', free, 'Std;Vertrag', '40;Angestellt')).emp).not.toHaveProperty('freelance');
  // five weeks, where there was no vacation before
  expect((await one('Flora Frei', free, 'Std;Vertrag;Arbeitstage', '40;Angestellt;Mo-Fr')).emp.vacationDaysPerYear).toBe(25);
  const still = await one('Felix Frei', free, 'Std', '12');
  expect([still.emp.freelance, still.row.free, still.emp.vacationDaysPerYear]).toEqual([true, true, 0]);
  expect((await one('Karl Fallweise', { casual: true, weeklyMinutes: 0, targetMode: 'plan' }, 'Std;Arbeitstage', '40;Mo-Fr')).emp).not.toHaveProperty('casual');
  expect((await one('Kim Fallweise', { casual: true, weeklyMinutes: 0, targetMode: 'plan' }, 'Ort', 'Wien')).row.casual).toBe(true);
  expect((await one('Gerda Gering', { maxMonthMinutes: 2600, weeklyMinutes: 600 }, 'Std', '40')).emp).not.toHaveProperty('maxMonthMinutes');
  expect((await one('Gabi Gering', { maxMonthMinutes: 2600, weeklyMinutes: 600 }, 'Std', '8')).emp.maxMonthMinutes).toBe(2600);
  expect((await one('Alma Allin', { allIn: true }, 'All-in', 'nein')).emp.allIn).toBe(false);
  expect((await one('Anton Allin', {}, 'All-in', 'ja')).emp.allIn).toBe(true);
  expect((await one('Arno Allin', { allIn: true }, 'Std', '40')).row.allIn).toBe(true);
});

it('asks for the hours where the last contract does not fit what the list says', async () => {
  for (const n of ['Anna Teil', 'Bea Gering', 'Dora Halb']) await former(n);
  await former('Tom Teil', { weeklyMinutes: 1200, workDays: [1, 2, 3] });
  await former('Zoe Ruf', { weeklyMinutes: 0, targetMode: 'plan' });
  const r = await list('Name;Beginn;Beschäftigung;Arbeitstage\nAnna Teil;4.12.2027;Teilzeit;\nBea Gering;4.12.2027;geringfügig;\nDora Halb;4.12.2027;;halbtags\nTom Teil;4.12.2027;Teilzeit;\nZoe Ruf;4.12.2027;;Mo-Fr');
  expect(r.rows.map((x) => x.state)).toEqual(['error', 'error', 'error', 'back', 'error']);
  for (const i of [0, 1, 2, 4]) expect(r.rows[i].error).toContain('Wochenstunden fehlen');
});

it('a number of days that fits says nothing against the days of the last contract', async () => {
  const sets: Array<[string, number, number[], string]> = [['Anna Di', 2400, [2, 3, 4, 5, 6], '40;5'], ['Bea Di', 2880, [2, 3, 4, 5, 6, 7], '48;6'], ['Cora Mi', 1440, [3, 4, 5], '24;3']];
  for (const [n, weeklyMinutes, workDays] of sets) await former(n, { weeklyMinutes, workDays });
  const r = await list(`Name;Beginn;Std;Tage/Woche\n${sets.map(([n, , , c]) => `${n};4.12.2027;${c}`).join('\n')}`);
  expect(r.rows.map((x) => [x.state, x.workDays])).toEqual(sets.map(([, , d]) => ['back', d]));
});

it('the number of days and the area are only used where nothing says it better', async () => {
  const cols = async (head: string, ...rows: string[]) => ((t) => [t.table.headers[t.columns.workDays] ?? null, t.table.headers[t.columns.department] ?? null])(await post({ text: [`Name;${head}`, ...rows.map((r, i) => `${['Mia', 'Ivo'][i]} Neu;${r}`)].join('\n') }));
  expect(await cols('Tage/Woche;Arbeitstage', '5;Di-Sa', '5;Mo-Fr')).toEqual(['Arbeitstage', null]);
  expect(await cols('Tage/Woche;Dienst', '5;Di-Sa', '5;Mo-Fr')).toEqual(['Dienst', null]);
  expect((await cols('Tage/Woche Homeoffice', '2', '1'))[0]).toBe(null);
  expect((await cols('Einsatzbereich;Abteilung', 'Haus A;Küche', 'Haus B;Service'))[1]).toBe('Abteilung');
});

it('asks which week is the long one, and keeps the vacation in proportion to the days', async () => {
  await former('Lena Lang');
  const t = await post({ text: 'Name;Beginn;Std;Arbeitstage\nLena Lang;4.12.2027;38,5;lange/kurze Woche' });
  expect((await b.call(route.POST, { body: { table: t.table, columns: t.columns, dryRun: false } })).status).toBe(400);
  await former('Sepp Sechs', { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], vacationDaysPerYear: 30 });
  expect((await list('Name;Beginn;Std;Arbeitstage\nSepp Sechs;4.12.2027;32;Mo-Do')).rows[0].vacationDays).toBe(24);
  const turn = { first: { 1: 540, 2: 540, 3: 540, 4: 540, 5: 540 }, second: { 1: 540, 2: 540, 3: 540, 4: 540 }, since: '2026-12-07' };
  await former('Willi Wechsel', { weeklyMinutes: 2430, workDays: [1, 2, 3, 4, 5], weeks: turn, vacationDaysPerYear: 22.5 });
  expect((await list('Name;Beginn;Std;Arbeitstage\nWilli Wechsel;4.12.2027;40;Mo-Fr')).rows[0].vacationDays).toBe(25);
  expect((await list('Name;Beginn;Urlaubstage\nWilli Wechsel;4.12.2027;25', { vacationBasis: 5 })).rows[0].vacationDays).toBe(22.5);
  expect((await list('Name;Beginn\nWilli Wechsel;4.12.2027')).rows[0]).toMatchObject({ vacationDays: 22.5, weeks: turn });
});

it('an address that somebody else has now does not bring the former person back', async () => {
  const id = await former('Anna Alt');
  await b.db.query(`update zt_users set email = 'rezeption@almblick.at', personnel_no = '5' where id = $1`, [id]);
  for (const line of ['9;Mia Neu;rezeption@almblick.at;4.12.2027', '9;Anna Alt;rezeption@almblick.at;4.12.2027', ';Mia Neu;rezeption@almblick.at;4.12.2027']) {
    const [row] = (await list(`Nr;Name;E-Mail;Beginn\n${line}`)).rows;
    expect([row.state, row.error], line).toEqual(['error', expect.stringContaining('Mit dieser E-Mail ist Anna Alt (Nr. 5) angelegt')]);
  }
  // another surname since
  expect((await list('Name;E-Mail;Beginn\nAnna Huber;rezeption@almblick.at;4.12.2027')).rows[0]).toMatchObject({ state: 'back', account: 'Anna Alt' });
});

it('nobody new is put under somebody who can not come back yet', async () => {
  const lutz = await former('Lutz Lang', {}, false);
  const text = 'Name;Beginn;Vorgesetzter\nLutz Lang;4.12.2027;\nMia Neu;4.12.2027;Lutz Lang';
  expect((await list(text)).rows[1].leadNote).toContain('nicht gefunden');
  const r = await list(text, { dryRun: false });
  expect([(await b.user(lutz)).active, (await b.user(r.ids[0])).manager_id]).toEqual([false, null]);
});

it('takes over what else the list has about them', async () => {
  const id = await former('Anna Alt');
  const r = await list('Nr;Name;Beginn;Abteilung;Telefon;Sprache;Geburtsdatum;Kostensatz;Vorgesetzter;Staplerschein\n77;Anna Alt;4.12.2027;Küche;+43 664 1234567;Türkisch;24.3.2011;28,50;Mia Neu;31.12.2028\n78;Mia Neu;4.12.2027;Küche;;;;;;', { dryRun: false, qualifications: [9] });
  expect(r.rows.map((x) => x.state)).toEqual(['back', 'new']);
  const u = await b.user(id);
  expect([u.personnel_no, u.lang, u.manager_id, u.phone]).toEqual(['77', 'tr', r.ids[0], expect.stringContaining('664')]);
  expect(u.department_id).toBe((await b.user(r.ids[0])).department_id);
  expect(u.department_id).toBeTruthy();
  expect(await emp(id)).toMatchObject({ birthDate: '2011-03-24', hourlyCost: 28.5 });
  expect((await b.db.query(`select valid_until::text as d from zt_user_qualifications where user_id = $1`, [id])).rows).toEqual([{ d: '2028-12-31' }]);
  // a number that somebody has
  await former('Berta Alt');
  expect((await list('Nr;Name;Beginn\n77;Berta Alt;4.12.2027')).rows[0].error).toContain('Personalnummer hat schon Anna Alt');
});

it('counts the same invitations before and after, and long weeks can be work with readiness', async () => {
  const id = await former('Maria Mail', { weeklyMinutes: 2400 });
  await b.db.query(`update zt_users set email = 'maria@almblick.at', invited_at = null, last_login_at = null where id = $1`, [id]);
  const text = 'Name;E-Mail;Beginn;Std\nMaria Mail;maria@almblick.at;4.12.2027;48\nMia Neu;mia@almblick.at;4.12.2027;40';
  const count = async (more: object) => { const t = await post({ text }); return post({ table: t.table, columns: t.columns, ...more }); };
  expect((await count({})).invitable).toBe(2);
  expect((await count({ dryRun: false, invite: true, readiness: true })).invited).toBe(2);
  expect((await emp(id)).readinessWeekMinutes).toBe(2880);
});
