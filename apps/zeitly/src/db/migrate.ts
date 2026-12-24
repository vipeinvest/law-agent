import type { Db } from './client';
import { MIGRATIONS } from './migrations';

/** Transaction-scoped advisory lock: replicas that start together apply migrations one after the other. */
const MIGRATION_LOCK = 7_317_003;

export async function migrate(db: Db): Promise<string[]> {
  const applied: string[] = [];
  await db.tx(async (c) => {
    await c.query(`select pg_advisory_xact_lock($1)`, [MIGRATION_LOCK]);
    await c.exec(`create table if not exists zt_migrations (name text primary key, applied_at timestamptz not null default now()); alter table zt_migrations enable row level security;`);
  });
  for (const m of MIGRATIONS) {
    const ran = await db.tx(async (c) => {
      await c.query(`select pg_advisory_xact_lock($1)`, [MIGRATION_LOCK]);
      const { rows } = await c.query(`select 1 from zt_migrations where name = $1`, [m.name]);
      if (rows.length) return false; // another replica was faster
      await c.exec(m.sql);
      await c.query(`insert into zt_migrations (name) values ($1)`, [m.name]);
      return true;
    });
    if (ran) applied.push(m.name);
  }
  return applied;
}
