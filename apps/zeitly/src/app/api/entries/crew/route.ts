import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { bookCrewDay, crewSchema } from '@/lib/crew-day';

export const dynamic = 'force-dynamic';

/** Books one day for several people of the team, all of them or none. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, crewSchema);
  return json(await bookCrewDay(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b), { status: 201 });
});
