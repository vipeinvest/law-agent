import { describe, expect, it } from 'vitest';
import { createDb } from '@/db/client';
import { migrate } from '@/db/migrate';
import { MIGRATIONS } from '@/db/migrations';

/**
 * PGlite runs everything one after another, so two app instances starting together can only be tested on a real server:
 * TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres pnpm test
 * Every round creates a database of its own on that server and drops it afterwards.
 */
const SERVER = process.env.TEST_POSTGRES_URL;
const ROUNDS = 6;

describe.skipIf(!SERVER)('several app instances starting together on Postgres', () => {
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
