import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { answerOffer } from '@/lib/replacement';

export const dynamic = 'force-dynamic';

/** The person who was asked to take a shift says yes or no. */
export const POST = handler(async (req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!z.string().uuid().safeParse(params.id).success) return fail(404, 'Anfrage nicht gefunden.');
  const { yes } = await parseBody(req, z.object({ yes: z.boolean() }));
  return json(await answerOffer(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, params.id, yes));
});
