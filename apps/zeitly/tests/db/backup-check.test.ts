import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { nextHeadersMock } from '../helpers/app';
import { addOrg, mails, openTestDb } from '../support/app';

vi.mock('next/headers', () => nextHeadersMock());

import { backupWarning, tellOfBackup } from '@/lib/backup-check';
import { env } from '@/lib/env';

/** The nightly backup reports itself in zt_jobs; when it stops, /api/health and a mail to the operator say so. */
let db: Db;
const company = (age: string) => db.query(`update zt_orgs set created_at = now() - $1::interval`, [age]);
const backup = (age: string) => db.query(`insert into zt_jobs (name, ok_at) values ('backup', now() - $1::interval) on conflict (name) do update set ok_at = excluded.ok_at`, [age]);

beforeAll(async () => {
  db = { ...(await openTestDb()), kind: 'pg' }; // a demo in memory has no backup
});
beforeEach(async () => {
  await db.exec(`delete from zt_jobs; delete from zt_rate_limits; delete from zt_orgs;`);
  mails.length = 0;
});
afterAll(() => db.close());

it('needs none before there is a company, and leaves a new one two days', async () => {
  expect(await backupWarning(db)).toBeNull();
  await addOrg(db, 'holzer');
  await company('47 hours');
  expect(await backupWarning(db)).toBeNull();
  await company('49 hours');
  expect(await backupWarning(db)).toMatch(/never been a backup/);
  expect(await backupWarning({ ...db, kind: 'pglite' })).toBeNull();
});

it('is content with last night, not with three days ago', async () => {
  await addOrg(db, 'holzer');
  await company('1 year');
  await backup('26 hours');
  expect(await backupWarning(db)).toBeNull();
  expect(await tellOfBackup(db)).toBe(false);
  await backup('3 days');
  expect(await backupWarning(db)).toMatch(/^The last backup is from \d{4}-\d\d-\d\d /);
});

it('writes to the operator once a week, not every morning', async () => {
  await addOrg(db, 'holzer');
  await company('1 year');
  expect(await tellOfBackup(db)).toBe(true);
  expect(mails).toHaveLength(1);
  expect(mails[0]).toMatchObject({ to: env.operatorEmail, subject: 'Fairhours: Es gibt keine aktuelle Sicherung' });
  expect(mails[0].text).toContain('noch keine Sicherung');
  expect(await tellOfBackup(db)).toBe(false);
  await db.query(`update zt_rate_limits set resets_at = now() - interval '1 minute'`);
  await backup('5 days');
  expect(await tellOfBackup(db)).toBe(true);
  expect(mails[0].text).toMatch(/ist vom \d+\.\d+\.\d{4}\./);
});
