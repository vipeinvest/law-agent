import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { removeTrip, saveTrip, saveTripSchema } from '@/lib/trips';

export const dynamic = 'force-dynamic';

/** Own trips with the own vehicle: a new one, or with `id` a changed one. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, saveTripSchema);
  return json({ trip: await saveTrip(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b) });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeTrip(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
