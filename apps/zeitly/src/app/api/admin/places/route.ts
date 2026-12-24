import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { placesSchema, savePlaces } from '@/lib/places';

export const dynamic = 'force-dynamic';

/** Places of work that the company offers. */
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, placesSchema);
  return json({ places: await savePlaces(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b) });
});
