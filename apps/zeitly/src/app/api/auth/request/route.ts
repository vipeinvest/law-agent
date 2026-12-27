import { z } from 'zod';
import { cookies } from 'next/headers';
import { clientIp, requestLoginCode } from '@/lib/auth';
import { DEVICE_COOKIE } from '@/lib/device';
import { LANGS } from '@/i18n/core';
import { handler, json, parseBody } from '@/lib/api';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const { email, lang, join } = await parseBody(req, z.object({ email: z.string().email().max(200), lang: z.enum(LANGS).optional(), join: z.string().max(80).optional() }));
  const { accounts: _internal, ...res } = await requestLoginCode(email, clientIp(), cookies().get(DEVICE_COOKIE)?.value ?? null, lang, join);
  return json(res);
});
