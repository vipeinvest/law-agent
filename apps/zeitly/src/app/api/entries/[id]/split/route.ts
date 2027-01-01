import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { splitEntry, splitSchema } from '@/lib/entries';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { parts } = await parseBody(req, splitSchema);
  return json({ entries: await splitEntry(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, params.id, parts, s.org.time_zone) });
});
