import { z } from 'zod';
import { getDb } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { bookDuties } from '@/lib/oncall';

export const dynamic = 'force-dynamic';

/** Takes own days on call that are over into the records. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { dates } = await parseBody(req, z.object({ dates: z.array(isoDate).min(1).max(62) }));
  return json(await bookDuties(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, dates));
});
