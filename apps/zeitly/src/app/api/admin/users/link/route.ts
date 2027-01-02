import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { createJoinLink } from '@/lib/join';

export const dynamic = 'force-dynamic';

/** A link for somebody without an e-mail address, to be sent by WhatsApp or shown to them. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const { userId } = await parseBody(req, z.object({ userId: z.string().uuid() }));
  return json(await createJoinLink(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, userId));
});
