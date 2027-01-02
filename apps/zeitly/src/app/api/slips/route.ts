import { getDb } from '@/db/client';
import { slipSchema } from '@/domain/work-slip';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { saveSlip } from '@/lib/work-slips';

export const dynamic = 'force-dynamic';

/** A slip of one's own, signed by the customer or not. Sent again, it is the same one. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const r = await saveSlip(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, slipSchema));
  return json({ slip: r.slip }, { status: r.known ? 200 : 201 });
});
