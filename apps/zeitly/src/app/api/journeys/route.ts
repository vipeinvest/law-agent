import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { removeJourney, saveJourney, saveJourneySchema } from '@/lib/journeys';

export const dynamic = 'force-dynamic';

/** Own business journeys: a new one, or with `id` a changed one. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, saveJourneySchema);
  return json({ journey: await saveJourney(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b) });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeJourney(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
