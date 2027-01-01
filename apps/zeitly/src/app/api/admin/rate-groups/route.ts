import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { rateGroupsSchema, saveRateGroups } from '@/lib/rate-groups';

export const dynamic = 'force-dynamic';

export const PUT = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  await saveRateGroups(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, rateGroupsSchema));
  return json({ ok: true });
});
