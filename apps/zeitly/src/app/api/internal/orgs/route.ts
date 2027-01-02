import { z } from 'zod';
import { getDb } from '@/db/client';
import { ApiError, handler, json, parseBody } from '@/lib/api';
import { audit } from '@/lib/audit';
import { assertOperator } from '@/lib/cron-auth';
import { announceClosing, CLOSE_DAYS, keepOpen } from '@/lib/closing';
import { confirmOrder, tellConfirmed } from '@/lib/orders';
import type { OrgRow } from '@/lib/org';

export const dynamic = 'force-dynamic';

/** Companies with their trial, without anything about their staff. */
export const GET = handler(async (req) => {
  assertOperator(req, 'OPERATOR_SECRET');
  const { rows } = await (await getDb()).query(
    `select o.slug, o.name, o.plan, o.created_at, o.trial_ends_at, o.closes_at, o.closing_by, o.terms_version,
            (select count(*) from zt_users u where u.org_id = o.id and u.role <> 'payroll' and u.active and u.deleted_at is null)::int as people,
            (select max(e.created_at) from zt_time_entries e where e.org_id = o.id) as last_booking,
            r.created_at as ordered_at, r.company, r.address, r.uid_number, r.billing_email, r.price_text
       from zt_orgs o left join zt_orders r on r.org_id = o.id where o.deleted_at is null order by o.created_at desc`,
  );
  return json({ orgs: rows });
});

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('extend'), slug: z.string(), days: z.number().int().min(1).max(365) }),
  /** The company has a contract: no limits any more, and the AI helpers follow the setting of the server. */
  z.object({ action: z.literal('activate'), slug: z.string() }),
  /** The contract ends: deleted after so many days, with a mail to the owners. `keep` takes it back. */
  z.object({ action: z.literal('close'), slug: z.string(), days: z.number().int().min(1).max(365).default(CLOSE_DAYS) }),
  z.object({ action: z.literal('keep'), slug: z.string() }),
]);

export const POST = handler(async (req) => {
  assertOperator(req, 'OPERATOR_SECRET');
  const b = await parseBody(req, schema);
  const db = await getDb();
  const { rows: found } = await db.query<OrgRow>(`select * from zt_orgs where slug = $1 and deleted_at is null`, [b.slug]);
  if (b.action === 'close' || b.action === 'keep') {
    if (!found[0]) throw new ApiError(404, 'Keine Firma mit diesem Kürzel.');
    const system = { id: null, email: 'system', ip: null };
    if (b.action === 'close') {
      const { org, told } = await announceClosing(db, found[0].id, system, 'operator', b.days);
      return json({ slug: b.slug, closesAt: org.closes_at, ownerTold: told });
    }
    await keepOpen(db, found[0].id, system, 'operator');
    return json({ slug: b.slug, closesAt: null });
  }
  if (found[0]?.closes_at) throw new ApiError(409, 'Für diese Firma ist die Löschung vorgemerkt. Zuerst: {"action":"keep"}');
  // the switch and what follows from it stand or fall together
  const { org, told } = await db.tx(async (c) => {
    const { rows } = await c.query<OrgRow>(
      b.action === 'activate'
        ? `update zt_orgs set plan = 'active', trial_ends_at = null, settings = settings - 'ai', updated_at = now() where slug = $1 and deleted_at is null and closes_at is null and trial_ends_at is not null returning *`
        : `update zt_orgs set trial_ends_at = greatest(trial_ends_at, now()) + ($2 || ' days')::interval, updated_at = now() where slug = $1 and deleted_at is null and closes_at is null and trial_ends_at is not null returning *`,
      b.action === 'activate' ? [b.slug] : [b.slug, String(b.days)],
    );
    if (rows[0]) {
      await audit(c, { id: null, email: 'system', ip: null }, rows[0].id, `org.trial_${b.action}`, 'org', rows[0].id, null, { plan: rows[0].plan, trialEndsAt: rows[0].trial_ends_at });
      return { org: rows[0], told: b.action === 'activate' && (await confirmOrder(c, rows[0])) };
    }
    // confirmed already: a second time only sends the mail once more
    const { rows: again } = b.action === 'activate' ? await c.query<OrgRow>(`select o.* from zt_orgs o join zt_orders r on r.org_id = o.id where o.slug = $1 and o.deleted_at is null and r.confirmed_at is not null`, [b.slug]) : { rows: [] };
    if (!again[0]) throw new ApiError(404, 'Keine Firma in der Testphase mit diesem Kürzel.');
    return { org: again[0], told: true };
  });
  return json({ slug: org.slug, plan: org.plan, trialEndsAt: org.trial_ends_at, ...(told && { ownerTold: await tellConfirmed(db, org) }) });
});
