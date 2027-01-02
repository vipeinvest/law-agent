import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as users from '@/app/api/admin/users/route';
import * as preview from '@/app/api/admin/users/preview/route';
import { bootstrap } from '@/db/bootstrap';
import { evaluateOrgMonth } from '@/lib/export/common';
import { evaluateUserMonth, monthDue, openingBalance } from '@/lib/period';
import { approvePeriod, submitPeriod } from '@/lib/periods';
import { plannedPeople } from '@/lib/team';
import { addDays, toISODate } from '@/domain/time';
import { DEFAULT_EMPLOYMENT } from '@/domain/types';

let b: Bench;
let owner: string;
const today = toISODate(new Date(), 'Europe/Vienna');
const [Y, M] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
const create = (name: string, employment: object = {}) => b.call(users.POST, { body: { email: `${name.replace(/\W/g, '').toLowerCase()}@example.at`, name, role: 'employee', employment: { ...DEFAULT_EMPLOYMENT, ...employment }, sendInvite: false, sendOnboarding: false } });
const month = async (u: string, y: number, m: number) => (await evaluateUserMonth(b.db, await b.org(), await b.user(u), y, m)).summary;

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
  await b.as(owner);
});
afterAll(async () => {
  await b.close();
});

describe('the time account starts with the time recording', () => {
  it('hired in 2019, entered today: balance is the opening balance', async () => {
    const r = await create('Karin Altgedient', { startDate: '2019-03-01', openingBalanceMinutes: 90 });
    expect(r.status).toBe(201);
    expect(r.body.user.employment.trackingStart).toBe(today);
    const s = await month(r.body.user.id, Y, M);
    expect(s.balanceStartMinutes).toBe(90);
    expect(s.days.filter((d) => d.date < today).every((d) => d.targetMinutes === 0 && d.creditMinutes === 0)).toBe(true);
  });
  it('days before it do not change the balance, but are checked and counted as days off', async () => {
    const u = await b.addUser('employee', 'Peter Mitte', { startDate: '2020-01-01', trackingStart: '2026-11-16' });
    await b.entry(u, '2026-11-03', '06:00', '20:00', 30);
    await b.entry(u, '2026-11-16', '08:00', '17:30', 30);
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-09','2026-11-10','vacation','approved')`, [b.orgId, u]);
    const s = await month(u, 2026, 11);
    expect([s.targetMinutes, s.absenceDays.vacation, s.balanceEndMinutes]).toEqual([11 * 480, 2, 540 - 11 * 480]);
    expect(s.violations.map((v) => v.code)).toContain('DAILY_MAX_EXCEEDED');
    expect((await openingBalance(b.db, await b.org(), await b.user(u), 2026, 12)).minutes).toBe(s.balanceEndMinutes);
  });
  it('the hire date counts when it is later, and people without the setting keep their account', async () => {
    const later = await b.addUser('employee', 'Lea Später', { startDate: '2026-12-01', trackingStart: '2026-10-01' });
    expect((await month(later, 2026, 12)).balanceStartMinutes).toBe(0);
    const before = await b.addUser('employee', 'Bert Bestand', { startDate: '2026-11-30' });
    expect((await month(before, 2026, 12)).balanceStartMinutes).toBe(-480);
  });
  it('shows what a change does to the account before it is saved, without saving it', async () => {
    const u = await b.addUser('employee', 'Vera Vorschau', { startDate: addDays(`${today.slice(0, 7)}-01`, -40) });
    const user = await b.user(u);
    const r = await b.call(preview.POST, { body: { id: u, employment: { ...user.employment, trackingStart: today } } });
    expect(r.status).toBe(200);
    expect(r.body.before).toBeLessThan(-480);
    expect(r.body.after).toBe(0);
    expect(await b.user(u)).toEqual(user);
  });
});

describe('people without time recording', () => {
  it('have no target and are left out of team, plan and export until something is booked', async () => {
    const u = await b.addUser('admin', 'Ines Ohne', { recordsTime: false });
    const names = async () => (await evaluateOrgMonth(b.db, await b.session(owner), 2026, 11)).employees.map((e) => e.user.name);
    expect((await month(u, 2026, 11)).targetMinutes).toBe(0);
    expect(await names()).not.toContain('Ines Ohne');
    expect((await plannedPeople(b.db, await b.session(owner))).map((x) => x.name)).not.toContain('Ines Ohne');
    await b.entry(u, '2026-11-03', '08:00', '12:00');
    expect(await names()).toContain('Ines Ohne');
  });
  it('the owner of a new company is one of them', async () => {
    Object.assign(process.env, { BOOTSTRAP_ORG_SLUG: 'neu', BOOTSTRAP_OWNER_EMAIL: 'chef@example.at' });
    await bootstrap(b.db);
    const { rows } = await b.db.query<{ employment: object }>(`select employment from zt_users where email = 'chef@example.at'`);
    expect(rows[0].employment).toMatchObject({ recordsTime: false });
  });
});

describe('which months somebody has to hand in', () => {
  const due = async (u: string, y: number, m: number) => monthDue(await evaluateUserMonth(b.db, await b.org(), await b.user(u), y, m));
  const actor = { id: null, email: 'test', ip: null };
  it('none before the start, none without time recording or with payroll access only, but every month with a booking', async () => {
    const u = await b.addUser('employee', 'Nina Neu', { trackingStart: '2026-11-16' });
    expect([await due(u, 2026, 10), await due(u, 2026, 11)]).toEqual([false, true]);
    await expect(submitPeriod(b.db, await b.session(u), actor, 2026, 10, null)).rejects.toThrow('nichts einzureichen');
    await b.entry(u, '2026-10-05', '08:00', '12:00');
    expect(await due(u, 2026, 10)).toBe(true);
    expect(await due(await b.addUser('admin', 'Olaf Ohne', { recordsTime: false }), 2026, 11)).toBe(false);
    expect(await due(await b.addUser('payroll', 'Lore Lohn'), 2026, 11)).toBe(false);
  });
  it('an absence alone does not bring people without time recording into the lists', async () => {
    const u = await b.addUser('admin', 'Ulla Urlaub', { recordsTime: false });
    await b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,'2026-11-09','2026-11-10','vacation','approved')`, [b.orgId, u]);
    expect((await evaluateOrgMonth(b.db, await b.session(owner), 2026, 11)).employees.map((e) => e.user.name)).not.toContain('Ulla Urlaub');
  });
  it('a later start begins with the opening balance although earlier months are closed', async () => {
    const u = await b.addUser('employee', 'Zoe Zurück', { startDate: '2026-09-01' });
    await approvePeriod(b.db, await b.session(owner), actor, u, 2026, 9);
    const set = async (e: object) => b.db.query(`update zt_users set employment = employment || $2::jsonb where id = $1`, [u, JSON.stringify(e)]);
    await set({ trackingStart: '2026-11-01', openingBalanceMinutes: 60 });
    expect((await month(u, 2026, 11)).balanceStartMinutes).toBe(60);
    const user = await b.user(u);
    const r = await b.call(preview.POST, { body: { id: u, employment: { ...user.employment, startDate: '2026-07-01', trackingStart: '2026-07-01' } } });
    expect(r.body.waiting).toEqual(['Juli 2026', 'August 2026']);
  });
});

describe('switching the time recording', () => {
  const save = (u: string, employment: object) => b.call(users.PATCH, { method: 'PATCH', body: { id: u, employment } });
  it('off only when nothing is open, and hours without an account change no balance', async () => {
    const u = await b.addUser('employee', 'Willi Wechsel');
    const id = await b.entry(u, '2026-11-03', '08:00', '12:00');
    const off = { ...(await b.user(u)).employment, recordsTime: false };
    expect((await save(u, off)).body.error).toContain('November 2026');
    await b.db.query(`insert into zt_timers (org_id, user_id, started_at) values ($1,$2, now())`, [b.orgId, u]);
    expect((await save(u, off)).body.error).toContain('läuft noch eine Uhr');
    await b.db.query(`delete from zt_timers where user_id = $1`, [u]);
    await b.db.query(`update zt_users set employment = $2 where id = $1`, [u, JSON.stringify(off)]);
    expect((await month(u, 2026, 11)).balanceEndMinutes).toBe(0);
    await b.db.query(`update zt_users set employment = $2 where id = $1`, [u, JSON.stringify({ ...off, recordsTime: true })]);
    await b.db.query(`update zt_time_entries set deleted_at = now() where id = $1`, [id]);
    expect((await save(u, off)).status).toBe(200);
  });
  it('an empty start chosen by the admin stays empty', async () => {
    const r = await create('Anna Ausdrücklich', { startDate: '2026-10-01', trackingStart: null });
    expect(r.body.user.employment.trackingStart).toBeNull();
  });
});
