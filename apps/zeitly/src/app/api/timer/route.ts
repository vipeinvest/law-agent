import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { getTimer } from '@/lib/repo';
import { trialOver } from '@/lib/trial';
import { clampAt, timerState } from '@/lib/timer';
import { runTimerAction, timerActionSchema } from '@/lib/timer-actions';

export const dynamic = 'force-dynamic';

export const GET = handler(async () => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const db = await getDb();
  const asOf = new Date().toISOString(); // before reading, so that an action booked meanwhile counts as newer
  return json({ ...timerState(await getTimer(db, s.user.id)), asOf, userId: s.user.id });
});

export const POST = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' }); // a clock that runs can always be ended
  if (!s) return unauthorized();
  const b = await parseBody(req, timerActionSchema);
  // a start that was tapped offline before the end still counts
  if (b.action === 'start' && s.org.trial_ends_at && clampAt(b.at) >= new Date(s.org.trial_ends_at).toISOString()) throw trialOver();
  return json(await runTimerAction(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b));
});
