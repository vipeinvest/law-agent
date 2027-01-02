import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { announceCorrection } from '@/lib/correction-mail';
import { correctionSchema, requestCorrection } from '@/lib/corrections';

export const dynamic = 'force-dynamic';

/** Asks for a change in a month that is closed already. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, correctionSchema);
  const db = await getDb();
  const row = await requestCorrection(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  await announceCorrection(db, s, row);
  return json({ id: row.id }, { status: 201 });
});
