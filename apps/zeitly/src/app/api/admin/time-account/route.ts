import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp, hasRole } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { bookAccount, bookingSchema, decideOvertime, decisionSchema, removeBooking } from '@/lib/time-account';

export const dynamic = 'force-dynamic';

const schema = z.union([decisionSchema, bookingSchema]);

/** Managers decide what becomes of the overtime of their people, admins also change the account itself. */
export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  const db = await getDb();
  if (b.action === 'decide') await decideOvertime(db, s, actor, b);
  else if (hasRole(s.user, 'admin')) await bookAccount(db, s, actor, b);
  else return unauthorized();
  return json({ ok: true });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeBooking(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
