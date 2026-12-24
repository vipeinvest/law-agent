import { z } from 'zod';
import { getDb } from '@/db/client';
import { ApiError, handler, json, parseBody } from '@/lib/api';
import { audit } from '@/lib/audit';
import { assertOperator } from '@/lib/cron-auth';
import type { OrgRow } from '@/lib/org';

export const dynamic = 'force-dynamic';

/** Companies with their trial, without anything about their staff. */
export const GET = handler(async (req) => {
  assertOperator(req, 'OPERATOR_SECRET');
  const { rows } = await (await getDb()).query(
    `select o.slug, o.name, o.plan, o.created_at, o.trial_ends_at, o.terms_version,
            (select count(*) from zt_users u where u.org_id = o.id and u.active and u.deleted_at is null)::int as people,
            (select max(e.created_at) from zt_time_entries e where e.org_id = o.id) as last_booking
       from zt_orgs o where o.deleted_at is null order by o.created_at desc`,
  );
  return json({ orgs: rows });
});

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('extend'), slug: z.string(), days: z.number().int().min(1).max(365) }),
  /** The company has a contract: no limits any more, and the AI helpers follow the setting of the server. */
  z.object({ action: z.literal('activate'), slug: z.string() }),
]);

export const POST = handler(async (req) => {
  assertOperator(req, 'OPERATOR_SECRET');
  const b = await parseBody(req, schema);
  const db = await getDb();
  const { rows } = await db.query<OrgRow>(
    b.action === 'activate'
      ? `update zt_orgs set plan = 'active', trial_ends_at = null, settings = settings - 'ai', updated_at = now() where slug = $1 and deleted_at is null and trial_ends_at is not null returning *`
      : `update zt_orgs set trial_ends_at = greatest(trial_ends_at, now()) + ($2 || ' days')::interval, updated_at = now() where slug = $1 and deleted_at is null and trial_ends_at is not null returning *`,
    b.action === 'activate' ? [b.slug] : [b.slug, String(b.days)],
  );
  if (!rows[0]) throw new ApiError(404, 'Keine Firma in der Testphase mit diesem Kürzel.');
  await audit(db, { id: null, email: 'system', ip: null }, rows[0].id, `org.trial_${b.action}`, 'org', rows[0].id, null, { plan: rows[0].plan, trialEndsAt: rows[0].trial_ends_at });
  return json({ slug: rows[0].slug, plan: rows[0].plan, trialEndsAt: rows[0].trial_ends_at });
});
