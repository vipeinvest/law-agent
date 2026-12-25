import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { saveYouth, youthSchema } from '@/lib/youth-register';

export const dynamic = 'force-dynamic';

/** What the list of young people says about one of them. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, youthSchema);
  await saveYouth(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  return json({ ok: true });
});
