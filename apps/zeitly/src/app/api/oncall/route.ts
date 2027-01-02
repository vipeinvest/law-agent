import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { bookDuties, bookDutiesSchema } from '@/lib/oncall';

export const dynamic = 'force-dynamic';

/** Takes own days on call that are over into the records. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { dates } = await parseBody(req, bookDutiesSchema);
  return json(await bookDuties(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, dates));
});
