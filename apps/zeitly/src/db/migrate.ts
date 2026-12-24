import type { Db } from './client';
import { MIGRATIONS } from './migrations';

/** A second app instance starting at the same moment waits here until the first one has committed. */
const LOCK = `select pg_advisory_xact_lock(hashtext('zt_migrations'))`;

export async function migrate(db: Db): Promise<string[]> {
  await db.tx(async (c) => {
    await c.query(LOCK); // "create table if not exists" alone fails when two instances create it together
    await c.exec(`create table if not exists zt_migrations (name text primary key, applied_at timestamptz not null default now()); alter table zt_migrations enable row level security;`);
  });
  const { rows } = await db.query<{ name: string }>(`select name from zt_migrations`);
  const done = new Set(rows.map((r) => r.name));
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.name)) continue;
    await db.tx(async (c) => {
      await c.query(LOCK); // whoever waited finds the migration applied
      if ((await c.query(`select 1 from zt_migrations where name = $1`, [m.name])).rows.length) return;
      await c.exec(m.sql);
      await c.query(`insert into zt_migrations (name) values ($1)`, [m.name]);
      applied.push(m.name);
    });
  }
  return applied;
}
