import { z } from 'zod';
import type { EntryLocation } from '@/domain/types';
import { getDb } from '@/db/client';
import { handler, json, parseBody } from '@/lib/api';
import { clientIp } from '@/lib/auth';
import { currentTablet, personByPin, tabletView } from '@/lib/tablet';
import { markRead } from '@/lib/notices';
import { startPlace } from '@/lib/places';
import { shiftNow } from '@/lib/roster';
import { notConnected } from '@/lib/tablet-errors';
import { assertStartAllowed, runTimerAction, timerActionSchema } from '@/lib/timer-actions';

export const dynamic = 'force-dynamic';

const schema = z.object({
  userId: z.string().uuid(),
  pin: z.string().regex(/^\d{4}$/, 'Die PIN hat 4 Ziffern.'),
  /** Without it the answer is only what the person sees. */
  act: timerActionSchema.pick({ at: true, projectId: true, endedAt: true, breakMinutes: true, startedAt: true, clientId: true }).extend({ action: z.enum(['start', 'stop', 'break_start', 'break_end']) }).optional(),
  /** A notice the person has read. */
  read: z.string().uuid().optional(),
});

/** Whoever stands in front of the tablet is neither at home nor on the way, whatever the shift says. */
const atWork = (l?: EntryLocation) => (l === 'remote' || l === 'field' ? undefined : l);

/** One person at the shared tablet. The PIN comes with every request, nobody stays signed in. */
export const POST = handler(async (req) => {
  const t = await currentTablet();
  if (!t) return notConnected();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const person = await personByPin(db, t.org, b.userId, b.pin);
  if (b.act) {
    const { user } = person;
    assertStartAllowed(t.org, b.act);
    await runTimerAction(db, { user, org: t.org, sessionId: `tablet:${t.id}` }, { id: user.id, email: user.email, ip: clientIp(), via: t.name }, b.act.action === 'start' ? { ...b.act, location: startPlace(t.org, t.location ?? atWork((await shiftNow(db, t.org, user.id))?.location)) } : b.act);
  }
  if (b.read) await markRead(db, t.org, person.user.id, b.read);
  return json(await tabletView(db, t.org, person));
});
