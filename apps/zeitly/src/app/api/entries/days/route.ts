import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { createDays, daysSchema } from '@/lib/fill-days';

export const dynamic = 'force-dynamic';

/** Books several days that have nothing yet, all of them or none. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, daysSchema);
  return json({ created: await createDays(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b) }, { status: 201 });
});
