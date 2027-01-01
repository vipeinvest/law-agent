import 'server-only';
import { byName } from '@/domain/by-name';
import type { DbClient } from '@/db/client';
import type { OrgRow, UserRow } from './org';
import { ensureSnapshot } from './period';
import type { SnapshotDifference } from './snapshot';

export interface BackfillResult {
  /** Months that got their snapshot in this run. */
  frozen: number;
  /** … of which a recalculation from today's data gives other figures. */
  different: number;
  failed: number;
}

/**
 * Gives every month that was approved before snapshots existed its snapshot (see ensureSnapshot).
 * Runs at start-up, one short transaction per month; a second run or a second replica finds nothing left to do.
 */
export async function backfillSnapshots(db: DbClient): Promise<BackfillResult> {
  const { rows } = await db.query<{ id: string; org_id: string; user_id: string }>(`select id, org_id, user_id from zt_periods where snapshot is null and status in ('approved','exported') order by org_id, user_id, year, month`);
  const out: BackfillResult = { frozen: 0, different: 0, failed: 0 };
  for (const r of rows) {
    try {
      const org = (await db.query<OrgRow>(`select * from zt_orgs where id = $1`, [r.org_id])).rows[0];
      const user = (await db.query<UserRow>(`select * from zt_users where id = $1`, [r.user_id])).rows[0];
      const snap = await ensureSnapshot(db, org, user, r.id);
      if (!snap) continue;
      out.frozen++;
      if (snap.differences?.length) out.different++;
    } catch (e) {
      out.failed++;
      console.error('[backfill] period', r.id, e instanceof Error ? e.message : e);
    }
  }
  if (rows.length) console.info(`[backfill] approved months frozen: ${out.frozen}, with differences: ${out.different}, failed: ${out.failed}`);
  return out;
}

export interface BackfilledDifference {
  id: string;
  user_id: string;
  name: string;
  year: number;
  month: number;
  differences: SnapshotDifference[];
}

/** Months approved before snapshots existed whose approved figures differ from today's calculation – for the admin. */
export async function listBackfillDifferences(db: DbClient, orgId: string): Promise<BackfilledDifference[]> {
  const { rows } = await db.query<BackfilledDifference>(
    `select p.id, p.user_id, u.name, p.year, p.month, p.snapshot->'differences' as differences from zt_periods p join zt_users u on u.id = p.user_id
      where p.org_id = $1 and p.status in ('approved','exported') and p.snapshot->>'origin' = 'backfill' and jsonb_array_length(coalesce(p.snapshot->'differences', '[]'::jsonb)) > 0
      order by p.year desc, p.month desc, u.name`,
    [orgId],
  );
  return rows.sort((a, b) => b.year - a.year || b.month - a.month || byName(a, b));
}
