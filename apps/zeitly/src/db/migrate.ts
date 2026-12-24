import type { Db, DbClient } from './client';
import { MIGRATIONS } from './migrations';

/** Two replicas may start together: the second one waits here until the first has committed its migration. */
const lock = (c: DbClient) => c.query(`select pg_advisory_xact_lock(hashtext('zt_migrations'))`);

export async function migrate(db: Db): Promise<string[]> {
  await db.tx(async (c) => {
    await lock(c);
    await c.exec(`create table if not exists zt_migrations (name text primary key, applied_at timestamptz not null default now()); alter table zt_migrations enable row level security;`);
  });
  const { rows } = await db.query<{ name: string }>(`select name from zt_migrations`);
  const done = new Set(rows.map((r) => r.name));
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.name)) continue;
    const ran = await db.tx(async (c) => {
      await lock(c);
      if ((await c.query(`select 1 from zt_migrations where name = $1`, [m.name])).rows.length) return false;
      await c.exec(m.sql);
      await c.query(`insert into zt_migrations (name) values ($1)`, [m.name]);
      return true;
    });
    if (ran) applied.push(m.name);
  }
  return applied;
}
