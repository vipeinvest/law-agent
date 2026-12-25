import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { countEvent, tooMany } from '@/lib/rate-limit';
import { askSwap, swapOptions } from '@/lib/swaps';

export const dynamic = 'force-dynamic';

const id = z.string().uuid();

/** What colleagues could give for this own shift. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const shift = id.safeParse(new URL(req.url).searchParams.get('shift'));
  return json({ options: shift.success ? await swapOptions(await getDb(), s, shift.data) : [] });
});

/** Asks the colleague who has the shift `take`. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, z.object({ give: id, take: id }));
  const db = await getDb();
  // each time a mail goes out
  const wait = await countEvent(db, `swap:${s.user.id}`, { max: 20, windowMinutes: 60 });
  if (wait) throw tooMany('Du hast in kurzer Zeit sehr oft gefragt.', wait);
  return json(await askSwap(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b.give, b.take));
});
