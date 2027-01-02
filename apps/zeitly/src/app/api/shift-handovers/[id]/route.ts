import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, unauthorized } from '@/lib/api';
import { keepShift, offerShift } from '@/lib/handover';
import { countEvent, tooMany } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const isId = (id: string) => z.string().uuid().safeParse(id).success;

/** The person would like to give away this shift of theirs. */
export const POST = handler(async (_req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!isId(params.id)) return fail(404, 'Schicht nicht gefunden.');
  const db = await getDb();
  // each time mails go out
  const wait = (await countEvent(db, `handover:${s.user.id}`, { max: 20, windowMinutes: 60 })) || (await countEvent(db, `handover:${s.user.id}:${params.id}`, { max: 5, windowMinutes: 24 * 60 }));
  if (wait) throw tooMany('Du hast in kurzer Zeit sehr oft Schichten abgegeben.', wait);
  return json(await offerShift(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, params.id));
});

/** They keep it after all. */
export const DELETE = handler(async (_req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!isId(params.id)) return fail(404, 'Schicht nicht gefunden.');
  return json(await keepShift(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, params.id));
});
