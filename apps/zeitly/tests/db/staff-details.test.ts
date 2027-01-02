import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as account from '@/app/api/admin/vacation/route';
import * as users from '@/app/api/admin/users/route';
import { addDays, toISODate } from '@/domain/time';
import { inviteUntold } from '@/lib/invite';
import { leavingNotes, leavingOf } from '@/lib/leaving';
import { getLastMails } from '@/lib/mail';
import { missingDetails, withoutRate } from '@/lib/staff-details';
import { vacationYear } from '@/lib/vacation';

let b: Bench;
beforeAll(async () => {
  b = await createBench();
});
afterAll(async () => {
  await b.close();
});

const today = toISODate(new Date(), 'Europe/Vienna');
const year = Number(today.slice(0, 4));

it('names who has no personnel number or no vacation balance, until both are entered', async () => {
  const admin = await b.addUser('admin', 'Ada Admin', { recordsTime: false, startDate: today });
  const old = await b.addUser('employee', 'Olga Alt', { startDate: '2019-03-01' });
  const fresh = await b.addUser('employee', 'Nina Neu', { startDate: today });
  await b.addUser('payroll', 'Lohnbüro');
  await b.db.query(`update zt_users set personnel_no = null`);
  await b.as(admin);
  const missing = async () => (await missingDetails(b.db, await b.session(admin))).filter((p) => [admin, old, fresh].includes(p.id));
  // whoever starts today brings nothing along
  // hired for single days: a number for payroll, but no vacation that anybody keeps
  const daily = await b.addUser('employee', 'Fanny Fallweise', { startDate: '2019-03-01', casual: true, weeklyMinutes: 0, targetMode: 'plan' });
  await b.db.query(`update zt_users set personnel_no = null`);
  expect((await missingDetails(b.db, await b.session(admin))).find((p) => p.id === daily)).toEqual({ id: daily, name: 'Fanny Fallweise', number: true, vacation: null });
  const trainer = await b.addUser('employee', 'Kim Kurs', { startDate: '2019-03-01', freelance: true, vacationDaysPerYear: 0 });
  await b.db.query(`update zt_users set personnel_no = null`);
  expect((await missingDetails(b.db, await b.session(admin))).find((p) => p.id === trainer)).toMatchObject({ vacation: null });
  expect(await missing()).toEqual([
    { id: fresh, name: 'Nina Neu', number: true, vacation: null },
    { id: old, name: 'Olga Alt', number: true, vacation: { perYear: 25, most: {}, taken: null } },
  ]);
  expect((await vacationYear(b.db, await b.org(), await b.user(old), year, today)).unknown).toBe(true);
  expect((await b.call(users.PATCH, { method: 'PATCH', body: { id: old, personnelNo: '17' } })).status).toBe(200);
  expect((await b.call(account.POST, { body: { userId: old, kind: 'start', date: `${today.slice(0, 7)}-01`, days: 8.5, note: null } })).status).toBe(201);
  expect((await missing()).map((p) => p.id)).toEqual([fresh]);
  expect(await vacationYear(b.db, await b.org(), await b.user(old), year, today)).toMatchObject({ unknown: false, left: 8.5 });
});

it('the number stays open over the turn of the year, and at the last payslip', async () => {
  const u = await b.addUser('employee', 'Jana Jahreswechsel', { startDate: '2015-01-01' });
  expect((await vacationYear(b.db, await b.org(), await b.user(u), year + 1, today)).unknown).toBe(true);
  const gone = await b.addUser('employee', 'Gero Gegangen', { startDate: '2015-01-01', endDate: today });
  await b.db.query(`update zt_users set active = false, personnel_no = null where id = $1`, [gone]);
  const admin = await b.addUser('admin', 'Otto Ordnung', { recordsTime: false, startDate: today });
  expect((await missingDetails(b.db, await b.session(admin))).find((p) => p.id === gone)).toMatchObject({ number: true, vacation: null });
});

it('a personnel number belongs to one person', async () => {
  await b.as(await b.addUser('admin', 'Nora Nummer', { recordsTime: false, startDate: today }));
  const [one, two] = [await b.addUser('employee', 'Eins'), await b.addUser('employee', 'Zwei')];
  const give = (id: string) => b.call(users.PATCH, { method: 'PATCH', body: { id, personnelNo: 'L77' } });
  expect((await give(one)).status).toBe(200);
  const again = await give(two);
  expect([again.status, again.body.error]).toEqual([409, 'Die Personalnummer L77 hat schon Eins.']);
  expect((await give(one)).status).toBe(200);
  // whoever left may pass the number on, and does not come back with it
  await b.db.query(`update zt_users set active = false where id = $1`, [one]);
  expect((await give(two)).status).toBe(200);
  const back = (body: object) => b.call(users.PATCH, { method: 'PATCH', body: { id: one, active: true, ...body } });
  expect((await back({})).status).toBe(409);
  expect((await back({ personnelNo: 'L78' })).status).toBe(200);
});

it('whoever leaves without a vacation balance gets no figure to be paid out by', async () => {
  const u = await b.addUser('employee', 'Lars Letzter', { startDate: '2015-01-01', endDate: `${year}-12-31` });
  const [l] = await leavingOf(b.db, await b.org(), [await b.user(u)], today);
  expect([l.unknown, leavingNotes(l).filter((n) => n.includes('Urlaubsstand ist nicht eingetragen')).length]).toEqual([true, 1]);
  await b.db.query(`insert into zt_vacation_bookings (org_id, user_id, kind, date, days) values ($1,$2,'start',$3,4)`, [b.orgId, u, `${year}-01-01`]);
  expect((await leavingOf(b.db, await b.org(), [await b.user(u)], today))[0]).toMatchObject({ unknown: false, vacation: { days: 4 } });
});

it('an account that ran through earlier years without a start still says what is open this year', async () => {
  const u = await b.addUser('employee', 'Lea Lange', { startDate: '2015-01-01' });
  await b.db.query(`update zt_users set created_at = $2 where id = $1`, [u, `${year - 2}-05-01T08:00:00Z`]);
  expect((await vacationYear(b.db, await b.org(), await b.user(u), year, today)).unknown).toBe(false);
});

it('the tax adviser is told what the access is for', async () => {
  const id = await b.addUser('payroll', 'Kanzlei Huber');
  await b.db.query(`update zt_users set invited_at = null, last_login_at = null where id = $1`, [id]);
  await inviteUntold(b.db, await b.org(), 'Ada Admin', [id]);
  const mail = getLastMails()[0];
  expect(mail.subject).toContain('Zugang zu den Lohndaten');
  expect(mail.text).toContain('Ändern kannst du dort keine Zeiten');
  expect(mail.text).not.toContain('erfasst Arbeitszeiten ab sofort');
});

it('a cost rate alone changes nothing else in the contract', async () => {
  const owner = await b.addUser('owner', 'Olga Inhaber', { startDate: today });
  const admin = await b.addUser('admin', 'Kai Kosten', { recordsTime: false, startDate: today });
  const u = await b.addUser('employee', 'Rita Rate', { weeklyMinutes: 1200, startDate: '2020-01-01' });
  const names = async (who: string) => (await withoutRate(b.db, await b.session(who))).people.map((p) => p.name);
  // an admin cannot change owners, and whoever records nothing costs nothing here
  expect(await names(owner)).toEqual(expect.arrayContaining(['Olga Inhaber', 'Rita Rate']));
  expect(await names(admin)).not.toContain('Olga Inhaber');
  expect(await names(admin)).not.toContain('Kai Kosten');
  expect((await withoutRate(b.db, await b.session(admin))).owners).toContain('Olga Inhaber');
  // somebody who left is asked about where their hours are looked at
  const gone = await b.addUser('employee', 'Gustav Gegangen', { startDate: '2020-01-01' });
  await b.entry(gone, '2026-02-03', '08:00', '16:00');
  await b.db.query(`update zt_users set active = false where id = $1`, [gone]);
  expect(await names(admin)).not.toContain('Gustav Gegangen');
  expect((await withoutRate(b.db, await b.session(admin), { from: '2026-02-01', to: '2026-02-28' })).people.map((p) => p.name)).toContain('Gustav Gegangen');
  const before = (await b.user(u)).employment;
  await b.as(admin);
  expect((await b.call(users.PATCH, { method: 'PATCH', body: { id: u, hourlyCost: 28.5 } })).status).toBe(200);
  expect((await b.user(u)).employment).toEqual({ ...before, hourlyCost: 28.5 });
  expect(await names(admin)).not.toContain('Rita Rate');
  expect((await b.call(users.PATCH, { method: 'PATCH', body: { id: u, hourlyCost: 2000 } })).status).toBe(400);
});

it('says what is open of a season without any vacation so far', async () => {
  const boss = await b.addUser('admin', 'Berta Saison', { recordsTime: false });
  const id = await b.addUser('employee', 'Sina Saison', { startDate: `${year - 1}-12-05`, endDate: `${year}-04-11`, vacationDaysPerYear: 30 });
  const long = await b.addUser('employee', 'Lara Lang', { startDate: '2019-03-01' });
  await b.as(boss);
  const of = async (who: string) => (await missingDetails(b.db, await b.session(boss))).find((p) => p.id === who)?.vacation?.most;
  const most = (await of(id))!;
  expect(most[year - 1]).toBe(30);
  expect(most[year]).toBeGreaterThan(10);
  expect(most[year]).toBeLessThan(11);
  expect(await of(long)).toEqual({});
});

it('knows of vacation that is entered already, so that it is not proposed again', async () => {
  const boss = await b.addUser('admin', 'Carla Saison', { recordsTime: false });
  const id = await b.addUser('employee', 'Ute Urlaub', { startDate: `${year - 1}-11-02`, vacationDaysPerYear: 25 });
  await b.as(boss);
  const most = async () => (await missingDetails(b.db, await b.session(boss))).find((p) => p.id === id)?.vacation;
  expect(await most()).toMatchObject({ most: { [year]: 50 }, taken: null });
  const off = (from: string, status: string) => b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, status) values ($1,$2,'vacation',$3,$3,$4)`, [b.orgId, id, from, status]);
  await off(`${year - 1}-11-09`, 'rejected');
  await off(addDays(today, 40), 'approved');
  expect((await most())!.taken).toBe(addDays(today, 40));
  await off(`${year - 1}-12-07`, 'requested');
  expect((await most())!.taken).toBe(`${year - 1}-12-07`);
});
