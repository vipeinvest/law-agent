import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { getTimer } from '@/lib/repo';
import { timerState } from '@/lib/timer';
import { runTimerAction, timerActionSchema } from '@/lib/timer-actions';

export const dynamic = 'force-dynamic';

export const GET = handler(async () => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const db = await getDb();
  return json({ ...timerState(await getTimer(db, s.user.id)), asOf: new Date().toISOString() });
});

export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, timerActionSchema);
  return json(await runTimerAction(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b));
});
