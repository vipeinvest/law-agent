import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { comeBack, returnSchema } from '@/lib/stays';
import { settleSwaps } from '@/lib/swap-end';

export const dynamic = 'force-dynamic';

/** Somebody who left starts again. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, returnSchema);
  const db = await getDb();
  await comeBack(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  await settleSwaps(db, s.org);
  return json({ ok: true });
});
