import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { removePin, setPins } from '@/lib/tablet';

export const dynamic = 'force-dynamic';

/** New PINs for the shared tablet, for oneself or the people one manages. The answer is the only time they can be read. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { userIds } = await parseBody(req, z.object({ userIds: z.array(z.string().uuid()).min(1).max(200) }));
  const res = json({ pins: await setPins(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, userIds) }, { status: 201 });
  res.headers.set('cache-control', 'no-store');
  return res;
});

export const DELETE = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const { userId } = await parseBody(req, z.object({ userId: z.string().uuid() }));
  await removePin(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, userId);
  return json({ ok: true });
});
