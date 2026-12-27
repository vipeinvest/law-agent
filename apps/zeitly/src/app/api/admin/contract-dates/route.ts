import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { closeContractDate, contractDateSchema, dropContractDate, saveContractDate } from '@/lib/contract-dates';

export const dynamic = 'force-dynamic';

const one = z.object({ id: z.string().uuid() });

/** Ends of trial periods and fixed terms, and other days to think of. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  await saveContractDate(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, contractDateSchema));
  return json({ ok: true });
});
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, one.extend({ done: z.boolean() }));
  await closeContractDate(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, b.id, b.done);
  return json({ ok: true });
});
export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  await dropContractDate(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, (await parseBody(req, one)).id);
  return json({ ok: true });
});
