import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { markBilled, removeSlip } from '@/lib/work-slips';

export const dynamic = 'force-dynamic';

/** These are on an invoice, or not any more. */
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, z.object({ ids: z.array(z.string().uuid()).min(1).max(1000), billed: z.boolean() }));
  return json({ changed: await markBilled(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b.ids, b.billed) });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeSlip(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
