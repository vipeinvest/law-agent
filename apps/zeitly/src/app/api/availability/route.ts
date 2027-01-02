import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { addAvailability, availabilitySchema, removeAvailability } from '@/lib/availability';

export const dynamic = 'force-dynamic';

/** When somebody can or cannot work; managers enter it for people who do not use the app. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, availabilitySchema);
  const { availability, planned } = await addAvailability(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  return json({ availability, planned: planned.map((x) => ({ date: x.date, start: x.start_time, end: x.end_time })) }, { status: 201 });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeAvailability(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
