import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { followRoster, followRosterSchema } from '@/lib/fixed-days';
import { settleSwaps } from '@/lib/swap-end';

export const dynamic = 'force-dynamic';

/** People with fixed days who work by the roster: from now on their hours to do come from it. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, followRosterSchema);
  const db = await getDb();
  const changed = await followRoster(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  await settleSwaps(db, s.org);
  return json({ changed });
});
