import { randomBytes } from 'node:crypto';
import { createDb, type Db } from '@/db/client';

/**
 * The database for one test file: PGlite, or real Postgres, which differs in clock, types and parallel requests.
 * ZEITLY_TEST_PG_SERVER=postgres://postgres@127.0.0.1:5432/postgres gives each file a new database on that server;
 * ZEITLY_TEST_PG_URL names one throw-away database, which is emptied, for a single file.
 */
export async function testDb(): Promise<Db> {
  const { ZEITLY_TEST_PG_SERVER: server, ZEITLY_TEST_PG_URL: url } = process.env;
  if (server) {
    const name = `zt_${randomBytes(8).toString('hex')}`;
    await onServer(server, `create database ${name}`);
    const own = new URL(server);
    own.pathname = `/${name}`;
    const db = await createDb({ kind: 'pg', url: own.href });
    const close = db.close.bind(db);
    db.close = async () => {
      await close();
      await onServer(server, `drop database if exists ${name} with (force)`);
    };
    return db;
  }
  const db = await createDb(url ? { kind: 'pg', url } : { kind: 'pglite' });
  if (url) await db.exec(`drop schema public cascade; create schema public;`);
  return db;
}

async function onServer(url: string, sql: string): Promise<void> {
  const db = await createDb({ kind: 'pg', url });
  try {
    await db.exec(sql);
  } finally {
    await db.close();
  }
}
