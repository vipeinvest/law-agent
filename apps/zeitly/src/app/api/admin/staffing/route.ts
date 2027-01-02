import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { removeStaffing, saveStaffing, staffingSchema } from '@/lib/staffing';

export const dynamic = 'force-dynamic';

/** How many people it takes somewhere at least; the roster shows where somebody is missing. */
export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, staffingSchema);
  const rule = await saveStaffing(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  return json({ rule }, { status: b.id ? 200 : 201 });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeStaffing(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
