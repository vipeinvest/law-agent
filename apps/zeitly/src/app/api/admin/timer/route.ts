import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { withUserLock } from '@/lib/locks';
import { getTimer } from '@/lib/repo';
import { assertCanManage } from '@/lib/team';
import { discardTimer, stopTimer } from '@/lib/timer';

export const dynamic = 'force-dynamic';

const schema = z
  .object({
    action: z.enum(['stop', 'discard']),
    userId: z.string().uuid(),
    /** start of the clock on the screen: another clock is never touched */
    startedAt: z.string().datetime(),
    endedAt: z.string().datetime().optional(),
    breakMinutes: z.number().int().min(0).max(600).optional(),
    reason: z.string().trim().min(3, 'Bitte einen Grund angeben.').max(200),
  })
  .refine((b) => b.action === 'discard' || b.endedAt, 'Bitte das Arbeitsende angeben.');

/** A manager ends the clock of somebody who forgot it. */
export const POST = handler(async (req) => {
  const s = await apiSession('manager', { afterTrial: 'open' });
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const user = await assertCanManage(db, s, b.userId);
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  await withUserLock(db, user.id, async (c) => {
    const t = await getTimer(c, user.id);
    if (!t || new Date(t.started_at).getTime() !== new Date(b.startedAt).getTime()) throw new ApiError(409, 'Diese Uhr läuft nicht mehr. Bitte die Seite neu laden.');
    if (b.action === 'discard') return discardTimer(c, s, actor, { user, reason: b.reason });
    await stopTimer(c, s, actor, undefined, undefined, b.endedAt, { user, reason: b.reason }, b.breakMinutes);
  });
  return json({ ok: true });
});
