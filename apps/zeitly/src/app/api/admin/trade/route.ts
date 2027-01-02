import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { chooseTrade, tradeSchema } from '@/lib/trade';

export const dynamic = 'force-dynamic';

/** One of the first steps: what the trade of the company brings along. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, tradeSchema);
  return json(await chooseTrade(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b));
});
