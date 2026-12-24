import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as users from '@/app/api/admin/users/route';
import * as preview from '@/app/api/admin/users/preview/route';
import { bootstrap } from '@/db/bootstrap';
import { evaluateOrgMonth } from '@/lib/export/common';
import { evaluateUserMonth, openingBalance } from '@/lib/period';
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
