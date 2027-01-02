import { z } from 'zod';
import { getDb } from '@/db/client';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { apiSession, clientIp } from '@/lib/auth';
import { inviteUntold, sendLoginInvite } from '@/lib/invite';
import { countEvent, tooMany } from '@/lib/rate-limit';
import type { UserRow } from '@/lib/org';

export const dynamic = 'force-dynamic';

/** Without userId: everybody who has not been told yet. With userId: that person again, as long as they have never signed in. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const { userId } = await parseBody(req, z.object({ userId: z.string().uuid().optional() }));
  const db = await getDb();
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  if (!userId) {
    const r = await inviteUntold(db, s.org, s.user.name);
    if (r.invited.length) await audit(db, actor, s.org.id, 'user.invite', 'org', s.org.id, null, { count: r.invited.length });
    return json({ invited: r.invited.length, notSent: r.notSent });
  }
  const { rows } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = $2 and active and deleted_at is null`, [s.org.id, userId]);
  if (!rows[0]) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  if (!rows[0].email) throw new ApiError(400, `Für ${rows[0].name} ist keine E-Mail-Adresse hinterlegt.`);
  if (rows[0].last_login_at) throw new ApiError(409, `${rows[0].name} hat sich schon angemeldet.`);
  const wait = await countEvent(db, `invite:${userId}`, { max: 3, windowMinutes: 24 * 60 });
  if (wait) throw tooMany('Diese Person wurde heute schon mehrmals eingeladen.', wait);
  if (!(await sendLoginInvite(db, s.org, rows[0], s.user.name))) throw new ApiError(502, 'Die Einladung konnte nicht gesendet werden. Bitte später nochmals versuchen.');
  await db.query(`update zt_users set invited_at = now() where id = $1`, [userId]);
  await audit(db, actor, s.org.id, 'user.invite', 'user', userId, null, null);
  return json({ invited: 1, notSent: [] });
});
