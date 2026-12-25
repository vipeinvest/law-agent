import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { markFirms, MAX_FIRMS } from '@/lib/firms';

export const dynamic = 'force-dynamic';

const periods = z.array(z.object({ id: z.string().uuid(), approvedAt: z.string().datetime() })).max(5000);
const items = z.array(z.string().uuid()).max(20_000).default([]);
const schema = z.object({ year: z.number().int().min(2020).max(2100), month: z.number().int().min(1).max(12), firms: z.array(z.object({ account: z.string().uuid(), periods, items })).min(1).max(MAX_FIRMS) });

/** Marks the months of several companies as handed over to payroll. */
export const POST = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  return json(await markFirms(await getDb(), s, clientIp(), b, b.firms));
});
