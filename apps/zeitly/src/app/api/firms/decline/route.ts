import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { declineFirm } from '@/lib/firms';

export const dynamic = 'force-dynamic';

/** Access to the payroll of a company that the person has nothing to do with is given back. */
export const POST = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const { account } = await parseBody(req, z.object({ account: z.string().uuid() }));
  await declineFirm(await getDb(), s, account, clientIp());
  return json({ ok: true });
});
