import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp, type Session } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { deputySchema, enterDeputy, removeDeputy } from '@/lib/deputies';

export const dynamic = 'force-dynamic';

const actorOf = (s: Session) => ({ id: s.user.id, email: s.user.email, ip: clientIp() });

export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  return json(await enterDeputy(await getDb(), s, actorOf(s), await parseBody(req, deputySchema)), { status: 201 });
});

export const DELETE = handler(async (req) => {
  // access can be taken away at any time
  const s = await apiSession('manager', { afterTrial: 'open' });
  if (!s) return unauthorized();
  return json(await removeDeputy(await getDb(), s, actorOf(s), (await parseBody(req, z.object({ id: z.string().uuid() }))).id));
});
