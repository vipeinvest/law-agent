import { z } from 'zod';
import { cookies } from 'next/headers';
import { getDb } from '@/db/client';
import { handler, json, parseBody } from '@/lib/api';
import { clientIp, destroySession, SESSION_COOKIE } from '@/lib/auth';
import { pairTablet, tabletCookieOptions, TABLET_COOKIE } from '@/lib/tablet';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const { code } = await parseBody(req, z.object({ code: z.string().min(1).max(40) }));
  const { token, name } = await pairTablet(await getDb(), code, clientIp());
  // everybody uses this device from now on, so nobody stays signed in on it
  await destroySession();
  cookies().delete(SESSION_COOKIE);
  cookies().set(TABLET_COOKIE, token, tabletCookieOptions());
  return json({ name });
});
