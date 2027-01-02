import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';

/** Payroll finds people by their number. Somebody who has left may give theirs to the account they come back with. */
export async function assertNumberFree(c: DbClient, orgId: string, no: string | null | undefined, userId: string | null): Promise<void> {
  if (!no?.trim()) return;
  await c.query(`select id from zt_orgs where id = $1 for update`, [orgId]); // two at the same time: the second one sees the first
  const { rows } = await c.query<{ name: string }>(`select name from zt_users where org_id = $1 and deleted_at is null and active and lower(personnel_no) = lower($2) and id is distinct from $3::uuid limit 1`, [orgId, no.trim(), userId]);
  if (rows.length) throw new ApiError(409, `Die Personalnummer ${no.trim()} hat schon ${rows[0].name}.`);
}
