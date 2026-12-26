import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody } from '@/lib/api';
import { clientIp } from '@/lib/auth';
import { currentTablet, personByPin } from '@/lib/tablet';
import { notConnected } from '@/lib/tablet-errors';
import { langSchema, timesAct, timesActSchema, timesView } from '@/lib/tablet-times';

export const dynamic = 'force-dynamic';

const schema = z.object({
  userId: z.string().uuid(),
  pin: z.string().regex(/^\d{4}$/, 'Die PIN hat 4 Ziffern.'),
  lang: langSchema.optional(),
  /** Without it the answer is only what the person sees. */
  act: timesActSchema.optional(),
});

/** Wrong or missing times at the shared tablet: the person reports them, whoever leads the person decides. The PIN comes with every request. */
export const POST = handler(async (req) => {
  const t = await currentTablet();
  if (!t) return notConnected();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const { user } = await personByPin(db, t.org, b.userId, b.pin);
  if (b.act) await timesAct(db, { user, org: t.org, sessionId: `tablet:${t.id}` }, { id: user.id, email: user.email, ip: clientIp(), via: t.name }, b.act, t.location);
  return json(await timesView(db, t.org, user, b.lang));
});
