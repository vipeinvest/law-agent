import { getDb } from '@/db/client';
import { handler, json, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { createCalendarLink, removeCalendarLink } from '@/lib/calendar-link';

export const dynamic = 'force-dynamic';

/** The own shifts in the calendar of the phone. The answer is the only time the address can be read. */
export const POST = handler(async () => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const res = json({ url: await createCalendarLink(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }) }, { status: 201 });
  res.headers.set('cache-control', 'no-store');
  return res;
});

export const DELETE = handler(async () => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  await removeCalendarLink(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() });
  return json({ ok: true });
});
