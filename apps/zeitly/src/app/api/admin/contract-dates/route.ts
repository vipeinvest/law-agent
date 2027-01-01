import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { closeContractDate, contractDateSchema, dropContractDate, leaveWithTerm, saveContractDate } from '@/lib/contract-dates';
import { settleSwaps } from '@/lib/swap-end';

export const dynamic = 'force-dynamic';

const one = z.object({ id: z.string().uuid() });

/** Ends of trial periods and fixed terms, and other days to think of. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  await saveContractDate(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, contractDateSchema));
  return json({ ok: true });
});
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, one.extend({ done: z.boolean() }));
  await closeContractDate(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b.id, b.done);
  return json({ ok: true });
});
/** The term of these people is also their last day of work. */
export const PUT = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const db = await getDb();
  const { ids } = await parseBody(req, z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }));
  const done = await leaveWithTerm(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, ids);
  if (done) await settleSwaps(db, s.org);
  return json({ ok: true, done });
});
export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  await dropContractDate(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, (await parseBody(req, one)).id);
  return json({ ok: true });
});
