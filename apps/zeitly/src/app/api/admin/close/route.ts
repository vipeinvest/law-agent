import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { announceClosing, keepOpen } from '@/lib/closing';
import { env } from '@/lib/env';
import { countEvent, tooMany } from '@/lib/rate-limit';
import { trialOf } from '@/lib/trial';

export const dynamic = 'force-dynamic';

const schema = z.discriminatedUnion('action', [z.object({ action: z.literal('close'), name: z.string().max(200) }), z.object({ action: z.literal('keep') })]);

/** The owner has the company deleted, or takes it back. With a contract that goes through the operator, who ends it as well. */
export const POST = handler(async (req) => {
  const s = await apiSession('owner', { afterTrial: 'open' });
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  if (b.action === 'keep') {
    await keepOpen(db, s.org.id, actor, 'owner');
    return json({ closesAt: null });
  }
  if (!trialOf(s.org)) throw new ApiError(409, `Deine Firma hat einen Vertrag. Zum Beenden schreib bitte an ${env.operatorEmail}.`);
  if (b.name.trim().toLowerCase() !== s.org.name.trim().toLowerCase()) throw new ApiError(400, 'Der Name stimmt nicht. Bitte genau so eingeben, wie er oben steht.');
  const wait = await countEvent(db, `closing:${s.org.id}`, { max: 5, windowMinutes: 24 * 60 }); // each one is a mail to all owners; taking it back always works
  if (wait) throw tooMany('Zu viele Änderungen an einem Tag.', wait);
  return json({ closesAt: (await announceClosing(db, s.org.id, actor, 'owner')).org.closes_at });
});
