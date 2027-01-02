import { z } from 'zod';
import { LANGS } from '@/i18n/core';
import { rememberLang } from '@/i18n/server';
import { PHONE_HINT, readPhone } from '@/domain/phone';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { saveLang, savePhone } from '@/lib/own-details';

export const dynamic = 'force-dynamic';

/** Language and phone number are what people set themselves; everything else about them belongs to the admins. */
export const PATCH = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const b = await parseBody(req, z.object({ lang: z.enum(LANGS).optional(), phone: z.string().max(100).nullable().optional() }).refine((b) => b.lang || b.phone !== undefined));
  const phone = b.phone?.trim() ? readPhone(b.phone) : null;
  if (b.phone?.trim() && !phone) throw new ApiError(400, PHONE_HINT);
  if (b.lang) {
    await saveLang(s.user, b.lang, clientIp());
    rememberLang(b.lang);
  }
  if (b.phone !== undefined) await savePhone(s.user, phone, clientIp());
  return json({ ok: true });
});
