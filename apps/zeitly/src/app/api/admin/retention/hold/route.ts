import { z } from 'zod';
import { getDb } from '@/db/client';
import { audit } from '@/lib/audit';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { lockRetention } from '@/lib/maintenance';

export const dynamic = 'force-dynamic';

const schema = z.object({ userId: z.string().uuid(), reason: z.string().trim().min(3, 'Bitte einen Grund angeben, zum Beispiel die Geschäftszahl.').max(200).nullable() });

/** Keeps the records of a person out of the retention run, or no longer. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin', { afterTrial: 'open' });
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const db = await getDb();
  return db.tx(async (c) => {
    await lockRetention(c, s.org.id);
    const { rows } = await c.query<{ reason: string | null }>(`select retention_hold as reason from zt_users where org_id = $1 and id = $2 and deleted_at is null for update`, [s.org.id, b.userId]);
    if (!rows[0]) return fail(404, 'Mitarbeiter nicht gefunden.');
    if (rows[0].reason !== b.reason) {
      await c.query(`update zt_users set retention_hold = $3 where org_id = $1 and id = $2`, [s.org.id, b.userId, b.reason]);
      await audit(c, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, b.reason ? 'user.hold' : 'user.release', 'user', b.userId, { reason: rows[0].reason }, { reason: b.reason });
    }
    return json({ ok: true });
  });
});
