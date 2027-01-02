import { afterEach, expect, it, vi } from 'vitest';
import { seedDemo } from '@/db/seed-demo';
import { getOrgBySlug, type UserRow } from '@/lib/org';
import { balanceAtStart } from '@/lib/period';
import { openTestDb } from '../support/app';

afterEach(() => vi.useRealTimers());

// the demo is built around today: it has to look like a real company on every day of the year
it.each(['2027-01-01', '2027-05-17'])('on %s the demo shows time accounts as in a real company', async (day) => {
  vi.useFakeTimers({ now: new Date(`${day}T09:00:00Z`), toFake: ['Date'] });
  const db = await openTestDb();
  await seedDemo(db);
  const org = (await getOrgBySlug(db, 'steinerfood'))!;
  const { rows } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and role <> 'payroll'`, [org.id]);
  expect(rows).toHaveLength(6);
  for (const u of rows) {
    const balance = await balanceAtStart(db, org, u, Number(day.slice(0, 4)), Number(day.slice(5, 7)));
    expect(Math.abs(balance), u.name).toBeLessThan(60 * 60);
  }
});
