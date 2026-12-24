import { z } from 'zod';
import { cookies, headers } from 'next/headers';
import { clientIp, hasRole, normalizeEmail, sessionCookieOptions, verifyLoginCode } from '@/lib/auth';
import { DEVICE_COOKIE, deviceCookieOptions, rememberDevice } from '@/lib/device';
import { fail, handler, json, parseBody } from '@/lib/api';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const { email, code, org } = await parseBody(req, z.object({ email: z.string().email(), code: z.string().regex(/^(\d{6}|\d{10})$/), org: z.string().nullable().optional() }));
  const device = cookies().get(DEVICE_COOKIE)?.value ?? null;
  const res = await verifyLoginCode(email, code, clientIp(), headers().get('user-agent'), org ?? null, device);
  if ('error' in res) return fail(401, res.error);
  if ('choose' in res) return json({ choose: res.choose });
  const { name, options } = sessionCookieOptions();
  cookies().set(name, res.token, options);
  cookies().set(DEVICE_COOKIE, rememberDevice(device, normalizeEmail(email)), deviceCookieOptions());
  const redirect = res.user.role === 'payroll' ? '/admin/export' : hasRole(res.user, 'admin') ? '/admin' : '/app';
  return json({ ok: true, redirect });
});
