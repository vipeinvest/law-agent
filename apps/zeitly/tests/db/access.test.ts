import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as orgRoute from '@/app/api/admin/org/route';
import * as usersRoute from '@/app/api/admin/users/route';
import { endAccess, openAccess } from '@/lib/access';
import { apiSession } from '@/lib/auth';
import { runHousekeeping } from '@/lib/maintenance';

let b: Bench;
let owner: string;
let admin: string;
const setting = async (accessAfterLeaving: unknown, by = admin) => {
  await b.as(by);
  return (await b.call(orgRoute.PATCH, { method: 'PATCH', body: { accessAfterLeaving } })).status;
};
const active = async (id: string) => (await b.user(id)).active;
const noon = (day: string) => new Date(`${day}T11:00:00Z`);
const list = async (today: string) => (await openAccess(b.db, await b.org(), today)).map((u) => [u.name, u.endDate, u.until]);

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin');
  admin = await b.addUser('admin', 'Ada Admin');
});
afterAll(async () => b.close());
beforeEach(async () => {
  await b.db.query(`update zt_users set active = false where id not in ($1, $2)`, [owner, admin]);
  await b.db.query(`update zt_orgs set settings = settings - 'accessAfterLeaving'`);
});

describe('access after the last day of work', () => {
  it('stays until somebody ends it, and is shown until then', async () => {
    const u = await b.addUser('employee', 'Lena Leaver', { endDate: '2026-11-30' });
    await b.addUser('employee', 'Bert Bleibt');
    expect(await list('2026-11-30')).toEqual([]);
    expect(await list('2026-12-01')).toEqual([['Lena Leaver', '2026-11-30', null]]);
    expect(await endAccess(b.db, noon('2028-01-01'))).toBe(0);
    await b.as(admin);
    expect((await b.call(usersRoute.PATCH, { method: 'PATCH', body: { id: u, active: false } })).status).toBe(200);
    expect(await list('2026-12-01')).toEqual([]);
  });

  it('ends by itself after the days that the company sets', async () => {
    expect(await setting(30)).toBe(200);
    const u = await b.addUser('employee', 'Lena Leaver', { endDate: '2026-11-30' });
    const stays = await b.addUser('employee', 'Bert Bleibt');
    expect(await list('2026-12-01')).toEqual([['Lena Leaver', '2026-11-30', '2026-12-31']]);
    await b.as(u);
    expect((await apiSession())?.user.id).toBe(u);
    expect(await endAccess(b.db, noon('2026-12-30'))).toBe(0);
    expect(await endAccess(b.db, noon('2026-12-31'))).toBe(1);
    expect([await active(u), await active(stays)]).toEqual([false, true]);
    expect(await apiSession()).toBeNull();
    const { rows } = await b.db.query<{ actor_email: string; after: object }>(`select actor_email, after from zt_audit_log where action = 'user.access_ended' and entity_id = $1`, [u]);
    expect(rows).toEqual([{ actor_email: 'system', after: { active: false, endDate: '2026-11-30' } }]);
    expect(await endAccess(b.db, noon('2027-01-01'))).toBe(0);
  });

  it('counts the day in the time zone of the company', async () => {
    await setting(0);
    const u = await b.addUser('employee', 'Lena Leaver', { endDate: '2026-11-30' });
    expect(await endAccess(b.db, new Date('2026-11-30T22:59:00Z'))).toBe(0);
    expect(await endAccess(b.db, new Date('2026-11-30T23:01:00Z'))).toBe(1);
    expect(await active(u)).toBe(false);
  });

  it('who is let in again stays in, until another last day is over', async () => {
    await setting(0);
    const u = await b.addUser('employee', 'Lena Leaver', { endDate: '2026-11-30' });
    await endAccess(b.db, noon('2026-12-01'));
    await b.db.query(`update zt_users set active = true where id = $1`, [u]);
    expect(await endAccess(b.db, noon('2026-12-05'))).toBe(0);
    expect(await list('2026-12-05')).toEqual([['Lena Leaver', '2026-11-30', null]]);
    await b.db.query(`update zt_users set employment = employment || '{"endDate":"2027-06-30"}' where id = $1`, [u]);
    expect(await endAccess(b.db, noon('2027-06-30'))).toBe(0);
    expect(await endAccess(b.db, noon('2027-07-01'))).toBe(1);
  });

  it('owners are never locked out by it', async () => {
    await setting(0);
    const other = await b.addUser('owner', 'Otto Inhaber', { endDate: '2026-11-30' });
    expect(await endAccess(b.db, noon('2027-07-01'))).toBe(0);
    expect(await active(other)).toBe(true);
    expect(await list('2027-07-01')).toEqual([['Otto Inhaber', '2026-11-30', null]]);
  });

  it('is part of the housekeeping, and only admins set it', async () => {
    const [u, manager] = [await b.addUser('employee', 'Lena Leaver', { startDate: '2020-01-01', endDate: '2020-11-30' }), await b.addUser('manager', 'Mia Leitung')];
    expect(await setting(0, manager)).toBe(401);
    expect(await setting(-1)).toBe(400);
    expect((await runHousekeeping(b.db)).accessEnded).toBe(0);
    expect(await setting(90)).toBe(200);
    expect((await runHousekeeping(b.db)).accessEnded).toBe(1);
    expect(await active(u)).toBe(false);
    expect(await setting(null)).toBe(200);
    expect((await b.org()).settings.accessAfterLeaving).toBeNull();
  });
});
