import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { payTrips, payTripsSchema, refuseTrip, refuseTripSchema, saveTripRules, saveTripRulesSchema } from '@/lib/trips';

export const dynamic = 'force-dynamic';

const schema = z.union([payTripsSchema.extend({ action: z.literal('pay') }), refuseTripSchema.extend({ action: z.literal('refuse') })]);

/** Trips go to payroll, or back to whoever entered them. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  const db = await getDb();
  return json(b.action === 'pay' ? await payTrips(db, s, actor, b) : await refuseTrip(db, s, actor, b));
});

/** Whether trips are entered here, and what a kilometre is worth. */
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  await saveTripRules(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, saveTripRulesSchema));
  return json({ ok: true });
});
