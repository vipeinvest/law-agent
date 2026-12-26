import { z } from 'zod';
import { cookies, headers } from 'next/headers';
import { getDb } from '@/db/client';
import { handler, json, parseBody } from '@/lib/api';
import { clientIp, sessionCookieOptions } from '@/lib/auth';
import { DEVICE_COOKIE, deviceCookieOptions, rememberDevice } from '@/lib/device';
import { assertOpen, confirmSignup } from '@/lib/signup';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  assertOpen();
  const { id, code } = await parseBody(req, z.object({ id: z.string().uuid(), code: z.string().regex(/^\d{6}$/) }));
  const { token, user } = await confirmSignup(await getDb(), id, code, clientIp(), headers().get('user-agent'));
  const { name, options } = sessionCookieOptions();
  cookies().set(name, token, options);
  cookies().set(DEVICE_COOKIE, rememberDevice(cookies().get(DEVICE_COOKIE)?.value ?? null, user.email!), deviceCookieOptions());
  return json({ ok: true, redirect: '/admin' });
});
