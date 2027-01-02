import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { changeHours, changeHoursSchema } from '@/lib/change-hours';
import { settleSwaps } from '@/lib/swap-end';

export const dynamic = 'force-dynamic';

/** Admins change the hours of several people at once. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, changeHoursSchema);
  const db = await getDb();
  const done = await changeHours(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  await settleSwaps(db, s.org);
  return json(done);
});
