import { getDb } from '@/db/client';
import { orderSchema } from '@/domain/order';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { placeOrder } from '@/lib/orders';

export const dynamic = 'force-dynamic';

/** The owner orders for the company, also after the trial is over. */
export const POST = handler(async (req) => {
  const s = await apiSession('owner', { afterTrial: 'open' });
  if (!s) return unauthorized();
  const b = await parseBody(req, orderSchema);
  return json(await placeOrder(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b));
});
