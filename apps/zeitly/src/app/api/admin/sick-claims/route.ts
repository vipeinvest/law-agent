import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { seesPayItems } from '@/lib/pay-items';
import { claimSchema, markClaim } from '@/lib/sick-subsidy';

export const dynamic = 'force-dynamic';

/** Whether the subsidy for a sick leave was claimed. The payroll office usually does that, so it may say so. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s || !seesPayItems(s.user)) return unauthorized();
  const b = await parseBody(req, claimSchema);
  await markClaim(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  return json({ ok: true });
});
