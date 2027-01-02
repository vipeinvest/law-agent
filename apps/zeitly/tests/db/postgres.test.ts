import { describe, expect, it } from 'vitest';
import { createDb } from '@/db/client';
import { migrate } from '@/db/migrate';
import { MIGRATIONS } from '@/db/migrations';
import { runTimerAction, type TimerActionBody } from '@/lib/timer-actions';
import { stopTimer } from '@/lib/timer';
import { publishWeek } from '@/lib/roster';
import { withUserLock } from '@/lib/locks';
import type { Session } from '@/lib/auth';

/**
 * PGlite runs everything one after another, so two app instances starting together can only be tested on a real server:
 * TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres pnpm test
 * Every round creates a database of its own on that server and drops it afterwards.
 */
const SERVER = process.env.TEST_POSTGRES_URL;
const ROUNDS = 6;

async function withDatabase(fn: (url: string) => Promise<void>) {
  const name = `fairhours_test_${process.pid}_${Date.now()}`;
  const url = new URL(SERVER!);
  url.pathname = `/${name}`;
  const admin = await createDb({ kind: 'pg', url: SERVER! });
  await admin.exec(`create database ${name}`);
  try {
    await fn(url.toString());
  } finally {
    await admin.exec(`drop database ${name} with (force)`);
    await admin.close();
  }
}

describe.skipIf(!SERVER)('several app instances starting together on Postgres', () => {
  async function startTogether(url: string) {
    const apps = await Promise.all([1, 2, 3].map(() => createDb({ kind: 'pg', url })));
    await Promise.all(apps.map((a) => a.query('select 1'))); // connected, so that the migrations really start at the same moment
    const results = await Promise.allSettled(apps.map((a) => migrate(a)));
    await Promise.all(apps.map((a) => a.close()));
    expect(results.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason))).toEqual([]);
    const applied = results.flatMap((r) => (r as PromiseFulfilledResult<string[]>).value);
    return applied.sort();
  }

  it('on an empty database', async () => {
    for (let i = 0; i < ROUNDS; i++) await withDatabase(async (url) => expect(await startTogether(url)).toEqual(MIGRATIONS.map((m) => m.name).sort()));
  });
  it('on a database of an earlier version', async () => {
    for (let i = 0; i < ROUNDS; i++)
      await withDatabase(async (url) => {
        const db = await createDb({ kind: 'pg', url });
        await db.exec(`create table zt_migrations (name text primary key, applied_at timestamptz not null default now())`);
        for (const m of MIGRATIONS.filter((x) => x.name < '0003')) {
          await db.exec(m.sql);
          await db.query(`insert into zt_migrations (name) values ($1)`, [m.name]);
        }
        await db.close();
        expect(await startTogether(url)).toEqual(MIGRATIONS.filter((m) => m.name >= '0003').map((m) => m.name).sort());
      });
  });
});

describe.skipIf(!SERVER)('the same clock from several devices at the same moment on Postgres', () => {
  it('is booked once and no action blocks another', async () => {
    await withDatabase(async (url) => {
      const db = await createDb({ kind: 'pg', url });
      try {
        await migrate(db);
        const org = (await db.query(`insert into zt_orgs (slug, name) values ('probe', 'Probe') returning *`)).rows[0];
        const user = (await db.query(`insert into zt_users (org_id, email, name) values ($1, 'a@example.at', 'Anna') returning *`, [org.id])).rows[0];
        const s = { user, org, sessionId: 'test' } as unknown as Session;
        const actor = { id: user.id as string, email: 'a@example.at', ip: null };
        for (let i = 0; i < 25; i++) {
          const { startedAt } = await runTimerAction(db, s, actor, { action: 'start', at: new Date(Date.now() - 3600_000).toISOString() });
          const stop = (): TimerActionBody => ({ action: 'stop', startedAt: startedAt!, clientId: crypto.randomUUID() });
          const results = await Promise.allSettled([
            runTimerAction(db, s, actor, stop()),
            stopTimer(db, s, actor),
            runTimerAction(db, s, actor, { action: 'break_start', startedAt: startedAt! }),
            runTimerAction(db, s, actor, stop()),
          ]);
          const refused = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as { status?: number; message: string }] : []));
          expect(refused.filter((e) => e.status !== 409).map((e) => e.message)).toEqual([]);
          expect((await db.query(`select 1 from zt_time_entries`)).rows).toHaveLength(i + 1);
        }
      } finally {
        await db.close();
      }
    });
  }, 30_000);
});

describe.skipIf(!SERVER)('a shift that changes while the week is being published on Postgres', () => {
  it('is checked as it is when it goes live', async () => {
    await withDatabase(async (url) => {
      const db = await createDb({ kind: 'pg', url });
      try {
        await migrate(db);
        const org = (await db.query(`insert into zt_orgs (slug, name) values ('probe', 'Probe') returning *`)).rows[0];
        const user = (await db.query(`insert into zt_users (org_id, email, name, role, employment) values ($1, 'a@example.at', 'Anna', 'owner', '{"startDate":"2026-01-01"}') returning *`, [org.id])).rows[0];
        const s = { user, org, sessionId: 'test' } as unknown as Session;
        const actor = { id: user.id as string, email: 'a@example.at', ip: null };
        await db.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes) values ($1,$2,'2027-02-02','08:00','14:00',0), ($1,$2,'2027-02-03','08:00','14:00',0)`, [org.id, user.id]);
        let publishing: ReturnType<typeof publishWeek> | undefined;
        await withUserLock(db, user.id as string, async (c) => {
          publishing = publishWeek(db, s, actor, '2027-02-01', { notify: false });
          await new Promise((r) => setTimeout(r, 300)); // it has read the plan and waits for this person
          await c.query(`update zt_shifts set start_time = '19:00', end_time = '01:00' where date = '2027-02-02'`);
        });
        const r = await publishing!;
        expect([r.stopped, r.published, r.checks.flatMap((k) => k.violations).length > 0]).toEqual([true, 0, true]);
      } finally {
        await db.close();
      }
    });
  });
});
