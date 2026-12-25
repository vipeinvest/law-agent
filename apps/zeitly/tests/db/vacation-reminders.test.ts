import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBench, nextHeadersMock, type Bench } from '../helpers/app';
vi.mock('next/headers', () => nextHeadersMock());
import * as absences from '@/app/api/absences/route';
import * as account from '@/app/api/admin/vacation/route';
import * as remind from '@/app/api/admin/vacation-reminders/route';
import * as notices from '@/app/api/notices/route';
import * as read from '@/app/api/notices/read/route';
import * as meExport from '@/app/api/me/export/route';
import type { Session } from '@/lib/auth';
import { getLastMails } from '@/lib/mail';
import { runHousekeeping, runRetention } from '@/lib/maintenance';
import { noticesFor, sentNotices } from '@/lib/notices';
import { oldVacation, reminderPeople, vacationReminders } from '@/lib/vacation-reminders';

let b: Bench;
let owner: string, nina: string, max: string, eva: string, tom: string, pay: string;
const start = async (userId: string, days: number, date = '2027-01-01') => {
  await b.as(owner);
  expect((await b.call(account.POST, { body: { userId, kind: 'start', date, days } })).status).toBe(201);
};
const send = async (as: string, userIds: string[], written = false) => (await b.as(as), b.call(remind.POST, { body: { userIds, written } }));
const session = async (id: string) => ({ org: await b.org(), user: await b.user(id) }) as Session;
const list = async (as: string) => {
  const s = await session(as);
  return oldVacation(b.db, s, await reminderPeople(b.db, s));
};
const off = (id: string, from: string, to: string, type = 'vacation', status = 'approved') => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status) values ($1,$2,$3,$4,$5,$6)`, [b.orgId, id, from, to, type, status]);
const laterOn = async (at: string) => {
  vi.setSystemTime(at);
  await b.db.query(`update zt_sessions set expires_at = '2040-01-01'`);
};
const history = async (id: string) => (await vacationReminders(b.db, b.orgId, [id])).get(id)!;
const inbox = async (id: string) => noticesFor(b.db, await b.org(), id, { unread: true });
const mailsTo = async (id: string) => {
  const { email } = await b.user(id);
  return getLastMails().filter((m) => m.to === email && m.template === 'notice');
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-09-01T08:00:00Z') });
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber', { startDate: '2020-01-01' });
  nina = await b.addUser('manager', 'Nina Leitung', { startDate: '2020-01-01' });
  max = await b.addUser('employee', 'Max Muster', { startDate: '2020-01-01' }, nina);
  tom = await b.addUser('employee', 'Tom Frei', { startDate: '2020-01-01' }, nina);
  eva = await b.addUser('employee', 'Eva Extern', { startDate: '2020-01-01' });
  pay = await b.addUser('payroll', 'Petra Lohn');
});
afterAll(async () => {
  await b.close();
  vi.useRealTimers();
});
beforeEach(async () => {
  vi.setSystemTime('2027-09-01T08:00:00Z');
  await b.db.query(`delete from zt_notices`);
  await b.db.query(`delete from zt_vacation_bookings`);
  await b.db.query(`delete from zt_absences`);
  getLastMails().length = 0;
});

describe('old vacation', () => {
  it('lists who has some, for managers only their team, without themselves', async () => {
    for (const [id, days] of [[max, 53], [tom, 50], [eva, 54], [nina, 55]] as const) await start(id, days);
    expect((await list(nina)).map((p) => [p.name, p.old, p.reachable, p.last])).toEqual([['Max Muster', 3, true, null]]);
    expect((await list(owner)).map((p) => [p.name, p.old])).toEqual([['Eva Extern', 4], ['Max Muster', 3], ['Nina Leitung', 5]]);
  });

  it('says how many days of work are left for it', async () => {
    await start(max, 53);
    vi.setSystemTime('2027-12-27T08:00:00Z'); // a Monday; Tuesday to Friday, New Year's Eve
    const free = (await list(nina))[0].workdays!;
    expect(free).toBeGreaterThan(2);
    expect(free).toBeLessThanOrEqual(4);
    vi.setSystemTime('2027-12-31T08:00:00Z');
    expect((await list(nina))[0].workdays).toBe(0);
    vi.setSystemTime('2027-09-01T08:00:00Z');
    await off(max, '2027-09-02', '2027-12-31', 'unpaid');
    expect((await list(nina))[0].workdays).toBe(0);
  });

  it('finds people without time recording and in payroll as well', async () => {
    const chef = await b.addUser('manager', 'Carla Chefin', { startDate: '2020-01-01', recordsTime: false });
    for (const id of [chef, pay]) await start(id, 53);
    expect((await list(owner)).map((p) => [p.name, p.reachable])).toEqual([['Carla Chefin', true], ['Petra Lohn', false]]);
  });
});

describe('reminding', () => {
  it('goes to the app and by mail, and it stays on record when it was read', async () => {
    await start(max, 53);
    const r = await send(nina, [max]);
    expect([r.status, r.body]).toEqual([201, { told: ['Max Muster'], skipped: [] }]);
    const [n] = await inbox(max);
    expect(n.title).toBe('Bitte nimm deinen alten Urlaub');
    expect(n.body).toContain('Von deinem Urlaub aus 2025 oder früher sind noch offen: 3 Tage.');
    expect(n.body).toContain('bis 31.12.2027');
    await vi.waitFor(async () => expect(await mailsTo(max)).toHaveLength(1));
    await vi.waitFor(async () => expect((await history(max))[0].mail).toBe('sent'));
    expect((await list(nina))[0].last).toMatchObject({ year: 2027, days: 3, from: 'Nina Leitung', readAt: null });
    await b.as(max);
    expect((await b.call(read.POST, { body: { id: n.id } })).status).toBe(200);
    expect((await history(max))[0].readAt).not.toBeNull();
    // stands with the vacation, not among the notices to the team
    expect(await sentNotices(b.db, await session(owner))).toEqual([]);
    expect(JSON.stringify((await b.call(meExport.GET, { url: '/api/me/export?format=json' })).body)).toContain('Bitte nimm deinen alten Urlaub');
  });

  it('in the language of the person, with the German text below', async () => {
    await start(max, 53);
    await b.db.query(`update zt_users set lang = 'en' where id = $1`, [max]);
    await send(nina, [max]);
    const [n] = await inbox(max);
    expect(n.title).toBe('Please take your old holiday');
    expect(n.body.indexOf('Please take this holiday by 31.12.2027')).toBeLessThan(n.body.indexOf('Bitte nimm diesen Urlaub bis 31.12.2027'));
    expect(n.body).toContain('3 days');
    await b.db.query(`update zt_users set lang = null where id = $1`, [max]);
  });

  it('once a day; later again, and then only the newest is shown', async () => {
    await start(max, 53);
    await send(nina, [max]);
    expect((await send(nina, [max])).body.told).toEqual(['Max Muster']);
    expect(await history(max)).toHaveLength(1);
    vi.setSystemTime('2027-10-01T08:00:00Z');
    await b.db.query(`update zt_sessions set expires_at = '2028-01-01'`);
    await b.as(max);
    expect((await b.call(absences.POST, { body: { type: 'vacation', dateFrom: '2027-11-02', dateTo: '2027-11-02' } })).status).toBe(201);
    await send(nina, [max]);
    expect((await history(max)).map((h) => h.days)).toEqual([2, 3]);
    expect((await inbox(max)).map((n) => n.body.includes('2 Tage'))).toEqual([true]);
  });

  it('leaves out who has nothing old any more or cannot see it', async () => {
    await start(max, 53);
    await start(tom, 53);
    await b.as(max);
    await b.call(absences.POST, { body: { type: 'vacation', dateFrom: '2027-11-08', dateTo: '2027-11-10' } });
    const { email } = await b.user(tom);
    await b.db.query(`update zt_users set email = null where id = $1`, [tom]);
    expect((await list(nina)).map((p) => [p.name, p.reachable])).toEqual([['Tom Frei', false]]);
    expect((await send(nina, [max, tom])).body).toEqual({ told: [], skipped: ['Max Muster', 'Tom Frei'] });
    expect([...(await history(max)), ...(await history(tom))]).toEqual([]);
    await b.db.query(`update zt_users set email = $2 where id = $1`, [tom, email]);
  });

  it('only for people one leads', async () => {
    await start(eva, 53);
    expect((await send(nina, [eva])).status).toBe(404);
    expect((await send(owner, [owner])).status).toBe(404);
    for (const who of [max, pay]) expect((await send(who, [eva])).status).toBe(401);
    expect(await history(eva)).toEqual([]);
  });

  it('two at the same time: one reminder', async () => {
    await start(max, 53);
    await b.as(nina);
    const both = await Promise.all([b.call(remind.POST, { body: { userIds: [max] } }), b.call(remind.POST, { body: { userIds: [max] } })]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await history(max)).toHaveLength(1);
  });
});

describe('what can go wrong', () => {
  it('a mail that did not go out is tried again on the same day', async () => {
    await start(max, 53);
    await send(nina, [max]);
    await vi.waitFor(async () => expect((await history(max))[0].mail).toBe('sent'));
    await b.db.query(`update zt_notice_recipients set mail = 'limit'`);
    expect((await history(max))[0].mail).toBe('failed');
    expect((await send(nina, [max])).body.told).toEqual(['Max Muster']);
    await vi.waitFor(async () => expect((await history(max))[0].mail).toBe('sent'));
    expect(await mailsTo(max)).toHaveLength(2);
    expect(await history(max)).toHaveLength(1);
  });

  it('days that were old last year already are told apart once the person had been reminded', async () => {
    await start(max, 53);
    await send(nina, [max]);
    expect((await list(nina))[0]).toMatchObject({ old: 3, lapsed: 0, told: true });
    vi.setSystemTime('2028-01-10T08:00:00Z');
    expect((await list(nina))[0]).toMatchObject({ old: 28, lapsed: 3, last: null, told: false });
    await off(max, '2028-01-11', '2028-01-12');
    expect((await list(nina))[0]).toMatchObject({ old: 26, lapsed: 1 });
    await b.db.query(`delete from zt_notices`);
    expect((await list(nina))[0]).toMatchObject({ old: 26, lapsed: 0 }); // nobody was told, so nothing can have lapsed
  });

  it('more old days than the reminder spoke of: not told yet', async () => {
    await start(max, 53);
    await off(max, '2027-11-08', '2027-11-09', 'vacation', 'requested');
    await send(nina, [max]);
    expect((await list(nina))[0]).toMatchObject({ old: 1, told: true });
    await b.db.query(`update zt_absences set status = 'rejected'`);
    expect((await list(nina))[0]).toMatchObject({ old: 3, told: false, last: { days: 1 } });
    await b.as(max);
    await b.call(read.POST, { body: { id: (await inbox(max))[0].id } });
    vi.setSystemTime('2027-09-01T08:05:00Z');
    await send(nina, [max]);
    expect((await list(nina))[0]).toMatchObject({ told: true, last: { days: 3, readAt: null }, readBefore: expect.anything() });
  });

  it('told on paper: only kept on record', async () => {
    await start(pay, 53);
    expect((await send(owner, [pay])).body.skipped).toEqual(['Petra Lohn']);
    expect((await send(owner, [pay], true)).body.told).toEqual(['Petra Lohn']);
    expect((await list(owner)).find((p) => p.id === pay)).toMatchObject({ told: true, last: { written: true, mail: 'none', days: 3 } });
    expect(await inbox(pay)).toEqual([]);
    expect(await mailsTo(pay)).toEqual([]);
  });

  it('cannot be withdrawn like a notice', async () => {
    await start(max, 53);
    await send(nina, [max]);
    for (const who of [nina, owner]) {
      await b.as(who);
      expect((await b.call(notices.DELETE, { method: 'DELETE', body: { id: (await history(max))[0].id } })).status).toBe(404);
    }
    expect(await inbox(max)).toHaveLength(1);
  });

  it('whoever stands in for the manager can send it, on those days only', async () => {
    await start(max, 53);
    const vera = await b.addUser('manager', 'Vera Vertretung', { startDate: '2020-01-01' });
    expect((await send(vera, [max])).status).toBe(404);
    await b.db.query(`insert into zt_deputies (id, org_id, user_id, deputy_id, date_from, date_to) values (gen_random_uuid(),$1,$2,$3,'2027-09-01','2027-09-03')`, [b.orgId, nina, vera]);
    expect((await send(vera, [max])).body.told).toEqual(['Max Muster']);
    await laterOn('2027-09-04T08:00:00Z');
    expect((await send(vera, [max])).status).toBe(404);
  });
});

describe('how long it is kept', () => {
  it('with the records of its year, longer than other notices', async () => {
    await start(max, 53);
    await start(eva, 53);
    await send(owner, [max, eva]);
    await b.db.query(`update zt_notices set created_at = '2020-01-01'`);
    await runHousekeeping(b.db);
    expect(await history(max)).toHaveLength(1);
    await b.db.query(`update zt_users set retention_hold = 'Verfahren' where id = $1`, [eva]);
    const run = async () => runRetention(b.db, b.orgId, { id: owner, email: null, ip: null });
    vi.setSystemTime('2034-12-30T08:00:00Z');
    await run();
    expect(await history(max)).toHaveLength(1);
    vi.setSystemTime('2035-01-02T08:00:00Z');
    await run();
    expect([(await history(max)).length, (await history(eva)).length]).toEqual([0, 1]);
    await b.db.query(`update zt_users set retention_hold = null where id = $1`, [eva]);
  });

  it('goes when the person is made anonymous', async () => {
    const gone = await b.addUser('employee', 'Gabi Geht', { startDate: '2020-01-01' }, nina);
    await start(gone, 53);
    await send(nina, [gone]);
    await b.db.query(`update zt_users set active = false, employment = employment || '{"endDate":"2027-10-01"}'::jsonb where id = $1`, [gone]);
    vi.setSystemTime('2035-01-02T08:00:00Z');
    await runRetention(b.db, b.orgId, { id: owner, email: null, ip: null });
    expect((await b.db.query(`select 1 from zt_notices where vacation_year is not null`)).rows).toEqual([]);
  });
});
