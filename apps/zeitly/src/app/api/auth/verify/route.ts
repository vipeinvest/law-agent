import { z } from 'zod';
import { cookies, headers } from 'next/headers';
import { clientIp, homeOf, normalizeEmail, sessionCookieOptions, verifyLoginCode } from '@/lib/auth';
import { DEVICE_COOKIE, deviceCookieOptions, rememberDevice } from '@/lib/device';
import { LANGS } from '@/i18n/core';
import { langOf, rememberLang } from '@/i18n/server';
import { saveLang } from '@/lib/own-details';
import { fail, handler, json, parseBody } from '@/lib/api';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const { email, code, org, lang, join } = await parseBody(req, z.object({ email: z.string().email(), code: z.string().regex(/^(\d{6}|\d{10})$/), org: z.string().nullable().optional(), /** only when it was chosen on the login page just now */ lang: z.enum(LANGS).optional(), /** from the link for people without an address */ join: z.string().max(80).optional() }));
  const device = cookies().get(DEVICE_COOKIE)?.value ?? null;
  const res = await verifyLoginCode(email, code, clientIp(), headers().get('user-agent'), org ?? null, device, join);
  if ('error' in res) return fail(401, res.error);
  if ('choose' in res) return json({ choose: res.choose });
  const { name, options } = sessionCookieOptions();
  cookies().set(name, res.token, options);
  cookies().set(DEVICE_COOKIE, rememberDevice(device, normalizeEmail(email)), deviceCookieOptions());
  if (lang) await saveLang(res.user, lang, clientIp());
  // without a setting the app goes on in the language of the login page
  rememberLang(lang ?? res.user.lang ?? langOf());
  return json({ ok: true, redirect: homeOf(res.user) });
});
