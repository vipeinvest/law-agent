import { expect, it } from 'vitest';
import { createDb } from '@/db/client';
import { migrate } from '@/db/migrate';
import { seedDemo } from '@/db/seed-demo';

/** Part of ops/test-backup.sh: something worth saving. */
it.skipIf(!process.env.ZEITLY_TEST_FILL)('fills the database to be saved', async () => {
  const db = await createDb({ kind: 'pg', url: process.env.ZEITLY_TEST_FILL! });
  await migrate(db);
  await seedDemo(db);
  await db.query(`insert into zt_files (org_id, user_id, kind, filename, mime, size_bytes, sha256, content, uploaded_via) select org_id, id, 'other', E'Ümläut\\t\\\\ "x".pdf', 'application/pdf', 4, 'x', decode('00ff0a5c', 'hex'), 'upload' from zt_users limit 1`);
  await db.close();
});

it.skipIf(!process.env.ZEITLY_TEST_RESTORED)('the app takes the restored database as it is', async () => {
  const db = await createDb({ kind: 'pg', url: process.env.ZEITLY_TEST_RESTORED! });
  expect(await migrate(db)).toEqual([]);
  expect((await db.query(`select 1 from zt_time_entries limit 1`)).rows).toHaveLength(1);
  await db.close();
});
