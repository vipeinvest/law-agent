import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '@/db/client';
import { migrate } from '@/db/migrate';
import { seedDemo } from '@/db/seed-demo';
import type { Session } from '@/lib/auth';
import type { OrgRow, UserRow } from '@/lib/org';
import { runHousekeeping } from '@/lib/maintenance';
import { runTimerAction } from '@/lib/timer-actions';

let db: Db;
let nina: Session;
let lukas: Session;
const H = 3600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = (s: Session) => ({ id: s.user.id, email: s.user.email, ip: null });
const run = (s: Session, body: Parameters<typeof runTimerAction>[3]) => runTimerAction(db, s, actor(s), body);
const entries = async (s: Session) => (await db.query<{ n: number }>(`select count(*)::int as n from zt_time_entries where user_id = $1 and source = 'timer' and note = 'WARTESCHLANGE'`, [s.user.id])).rows[0].n;

beforeAll(async () => {
  db = await createDb({ kind: 'pglite' });
  await migrate(db);
  await seedDemo(db);
  const session = async (email: string): Promise<Session> => {
    const user = (await db.query<UserRow>(`select * from zt_users where email = $1`, [email])).rows[0];
    const org = (await db.query<OrgRow>(`select * from zt_orgs where id = $1`, [user.org_id])).rows[0];
    return { user, org, sessionId: 'test' };
  };
  nina = await session('nina.hofer@steinerfood.com');
  lukas = await session('lukas.brandstaetter@steinerfood.com');
});
beforeEach(async () => {
  await db.query(`delete from zt_timers where user_id = any($1::uuid[])`, [[nina.user.id, lukas.user.id]]);
  await db.query(`delete from zt_time_entries where note = 'WARTESCHLANGE'`);
  await db.query(`delete from zt_client_actions`);
});
afterAll(async () => {
  await db.close();
});

describe('timer actions with a client id', () => {
  it('a repeated start and stop count once', async () => {
    const start = { action: 'start' as const, at: ago(2 * H), note: 'WARTESCHLANGE', clientId: id(1), userId: nina.user.id };
    const stop = { action: 'stop' as const, at: ago(H), clientId: id(2), userId: nina.user.id };
    expect((await run(nina, start)).running).toBe(true);
    const again = await run(nina, start);
    expect(again).toMatchObject({ running: true, repeated: true });
    await run(nina, stop);
    expect(await run(nina, stop)).toMatchObject({ running: false, repeated: true });
    expect(await run(nina, start)).toMatchObject({ running: false, repeated: true });
    expect(await entries(nina)).toBe(1);
  });
  it('repeats arriving at the same time count once', async () => {
    await run(nina, { action: 'start', at: ago(2 * H), note: 'WARTESCHLANGE', clientId: id(1) });
    const stop = { action: 'stop' as const, at: ago(H), clientId: id(2) };
    const res = await Promise.all([run(nina, stop), run(nina, stop), run(nina, stop)]);
    expect(res.filter((r) => !r.repeated)).toHaveLength(1);
    expect(await entries(nina)).toBe(1);
  });
  it('a refused action may be sent again with the same id', async () => {
    const stop = { action: 'stop' as const, clientId: id(3) };
    await expect(run(nina, stop)).rejects.toMatchObject({ status: 409 });
    await run(nina, { action: 'start', at: ago(H), note: 'WARTESCHLANGE' });
    expect((await run(nina, stop)).repeated).toBeUndefined();
    expect(await entries(nina)).toBe(1);
  });
  it('the same id of two people does not collide', async () => {
    await run(nina, { action: 'start', clientId: id(4) });
    expect((await run(lukas, { action: 'start', clientId: id(4) })).repeated).toBeUndefined();
  });
  it('an action of another person is refused and changes nothing', async () => {
    await expect(run(lukas, { action: 'start', clientId: id(5), userId: nina.user.id })).rejects.toMatchObject({ status: 403, details: { code: 'other_user' } });
    expect((await db.query(`select 1 from zt_timers where user_id = any($1::uuid[])`, [[nina.user.id, lukas.user.id]])).rows).toHaveLength(0);
  });
  it('an action that waited too long is refused instead of being booked at another time', async () => {
    await expect(run(nina, { action: 'start', at: ago(37 * H), clientId: id(6) })).rejects.toMatchObject({ status: 409 });
    expect((await db.query(`select 1 from zt_timers where user_id = $1`, [nina.user.id])).rows).toHaveLength(0);
    // a repeat of something already booked is still fine, however late the answer arrives
    await db.query(`insert into zt_client_actions (user_id, client_id, org_id) values ($1,$2,$3)`, [nina.user.id, id(7), nina.org.id]);
    expect(await run(nina, { action: 'start', at: ago(50 * H), clientId: id(7) })).toMatchObject({ repeated: true });
  });
  it('stop, break, change and discard count only for the clock they were tapped for', async () => {
    const first = ago(5 * H);
    const second = ago(2 * H);
    await run(nina, { action: 'start', at: first, note: 'WARTESCHLANGE' });
    await run(nina, { action: 'stop', at: ago(3 * H), startedAt: first });
    await run(nina, { action: 'start', at: second, note: 'WARTESCHLANGE' });
    for (const [i, action] of (['stop', 'break_start', 'break_end', 'update', 'discard'] as const).entries())
      await expect(run(nina, { action, at: ago(H), note: 'X', startedAt: first, clientId: id(20 + i) }), action).rejects.toMatchObject({ status: 409, message: expect.stringContaining('andere') });
    expect(await run(nina, { action: 'break_start', at: ago(H), startedAt: second })).toMatchObject({ running: true, onBreak: true, startedAt: second, note: 'WARTESCHLANGE' });
    await run(nina, { action: 'stop', at: ago(H / 2), startedAt: second, note: 'WARTESCHLANGE', clientId: id(30) });
    expect(await entries(nina)).toBe(2);
    // nothing runs any more: the reason is named as before
    await expect(run(nina, { action: 'stop', startedAt: second, clientId: id(31) })).rejects.toMatchObject({ status: 409, message: 'Keine laufende Zeiterfassung.' });
  });
  it('a clock whose stop is too old can be discarded; sending it twice is harmless', async () => {
    const start = ago(35.9 * H);
    await run(nina, { action: 'start', at: start });
    await expect(run(nina, { action: 'stop', at: ago(37 * H), startedAt: start, clientId: id(40) })).rejects.toMatchObject({ status: 409 });
    const discard = { action: 'discard' as const, at: ago(0), startedAt: start, clientId: id(41) };
    expect(await run(nina, discard)).toMatchObject({ running: false });
    expect(await run(nina, discard)).toMatchObject({ running: false, repeated: true });
    expect(await entries(nina)).toBe(0);
  });
  it('works without ids and reports the server time of the state', async () => {
    const res = await run(nina, { action: 'start' });
    expect(res.running).toBe(true);
    expect(Math.abs(Date.now() - new Date(res.asOf).getTime())).toBeLessThan(5000);
  });
  it('old ids are removed by housekeeping', async () => {
    await db.query(`insert into zt_client_actions (user_id, client_id, org_id, created_at) values ($1,$2,$3, now() - interval '100 days'), ($1,$4,$3, now() - interval '10 days')`, [nina.user.id, id(8), nina.org.id, id(9)]);
    await runHousekeeping(db);
    expect((await db.query<{ client_id: string }>(`select client_id from zt_client_actions`)).rows.map((r) => r.client_id)).toEqual([id(9)]);
  });
});

describe('migrations', () => {
  it('two replicas starting together both come up', async () => {
    const fresh = await createDb({ kind: 'pglite' });
    // both read the list of applied migrations before either has written one
    const [a, b] = await Promise.all([migrate(fresh), migrate(fresh)]);
    expect([...a, ...b]).toContain('0005_client_actions');
    expect((await fresh.query(`select 1 from zt_migrations where name = '0005_client_actions'`)).rows).toHaveLength(1);
    await fresh.close();
  });
});
