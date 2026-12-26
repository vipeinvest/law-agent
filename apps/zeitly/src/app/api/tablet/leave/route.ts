import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody } from '@/lib/api';
import { clientIp } from '@/lib/auth';
import { currentTablet, personByPin } from '@/lib/tablet';
import { notConnected } from '@/lib/tablet-errors';
import { leaveAct, leaveActSchema, leaveView, type LeaveView } from '@/lib/tablet-leave';

export const dynamic = 'force-dynamic';

const schema = z.object({
  userId: z.string().uuid(),
  pin: z.string().regex(/^\d{4}$/, 'Die PIN hat 4 Ziffern.'),
  /** Without it the answer is only what the person sees. */
  act: leaveActSchema.optional(),
});

/** Days off at the shared tablet, for people without a phone or an e-mail address. The PIN comes with every request. */
export const POST = handler(async (req) => {
  const t = await currentTablet();
  if (!t) return notConnected();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const { user } = await personByPin(db, t.org, b.userId, b.pin);
  const saved = b.act && (await leaveAct(db, { user, org: t.org, sessionId: `tablet:${t.id}` }, { id: user.id, email: user.email, ip: clientIp(), via: t.name }, b.act));
  const view: LeaveView = { ...(await leaveView(db, t.org, user)), ...(saved ? { saved: { ...saved, absence: { status: saved.absence!.status } } } : {}) };
  return json(view);
});
