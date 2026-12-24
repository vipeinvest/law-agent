import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { createPairingCode, removeTablet } from '@/lib/tablet';

export const dynamic = 'force-dynamic';

/** With id: a new code for a tablet that is known already. */
const schema = z.union([z.object({ id: z.string().uuid() }), z.object({ name: z.string().trim().min(1).max(60) })]);

export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  return json(await createPairingCode(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b), { status: 201 });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('admin', { afterTrial: 'open' }); // a lost tablet can be shut out at any time
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeTablet(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
