import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { markRead } from '@/lib/notices';

export const dynamic = 'force-dynamic';

/** The recipient confirms having read a notice. */
export const POST = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await markRead(await getDb(), s.org, s.user.id, id);
  return json({ ok: true });
});
