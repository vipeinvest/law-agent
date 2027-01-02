import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { answerSwap, withdrawSwap } from '@/lib/swaps';

export const dynamic = 'force-dynamic';

const isId = (id: string) => z.string().uuid().safeParse(id).success;

/** The colleague who was asked says yes or no. */
export const POST = handler(async (req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!isId(params.id)) return fail(404, 'Tauschanfrage nicht gefunden.');
  const { yes } = await parseBody(req, z.object({ yes: z.boolean() }));
  return json(await answerSwap(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, params.id, yes));
});

/** One of the two does not want it any more. */
export const DELETE = handler(async (_req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!isId(params.id)) return fail(404, 'Tauschanfrage nicht gefunden.');
  return json(await withdrawSwap(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, params.id));
});
