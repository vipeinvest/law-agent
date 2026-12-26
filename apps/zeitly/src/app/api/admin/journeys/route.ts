import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { payJourneys, payJourneysSchema, refuseJourney, refuseJourneySchema, reopenJourney, reopenJourneySchema, saveJourneyRules, saveJourneyRulesSchema } from '@/lib/journeys';

export const dynamic = 'force-dynamic';

const schema = z.union([payJourneysSchema.extend({ action: z.literal('pay') }), refuseJourneySchema.extend({ action: z.literal('refuse') }), reopenJourneySchema.extend({ action: z.literal('reopen') })]);

/** Journeys go to payroll, or back to whoever entered them. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  const db = await getDb();
  if (b.action === 'pay') return json(await payJourneys(db, s, actor, b));
  if (b.action === 'refuse') return json(await refuseJourney(db, s, actor, b));
  await reopenJourney(db, s, actor, b.id);
  return json({ ok: true });
});

/** Whether journeys are entered here, and what a day and a night are worth. */
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  await saveJourneyRules(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, saveJourneyRulesSchema));
  return json({ ok: true });
});
