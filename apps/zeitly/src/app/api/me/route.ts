import { z } from 'zod';
import { LANGS } from '@/i18n/core';
import { rememberLang } from '@/i18n/server';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { saveLang } from '@/lib/language';

export const dynamic = 'force-dynamic';

/** The language is the one thing people set themselves; everything else about them belongs to the admins. */
export const PATCH = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const { lang } = await parseBody(req, z.object({ lang: z.enum(LANGS) }));
  await saveLang(s.user, lang, clientIp());
  rememberLang(lang);
  return json({ ok: true });
});
