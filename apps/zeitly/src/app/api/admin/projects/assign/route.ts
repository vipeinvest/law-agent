import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { assignEntries, assignSchema } from '@/lib/project-report';

export const dynamic = 'force-dynamic';

/** Puts bookings of anybody in the company on a project, or takes them off. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, assignSchema);
  return json(await assignEntries(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b));
});
