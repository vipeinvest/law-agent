import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { casualSchema, markCasual } from '@/lib/casual';

export const dynamic = 'force-dynamic';

/** Marks days of casual workers as registered with the health insurance. The office does that, or payroll for it. */
export const POST = handler(async (req) => {
  const s = await apiSession('payroll');
  if (!s) return unauthorized();
  await markCasual(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, casualSchema));
  return json({ ok: true });
});
