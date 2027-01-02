import { z } from 'zod';
import { cookies, headers } from 'next/headers';
import { getDb } from '@/db/client';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp, homeOf, sessionCookieOptions, switchSession } from '@/lib/auth';
import { ownAccount } from '@/lib/firms';
import { rememberLang } from '@/i18n/server';

export const dynamic = 'force-dynamic';

/** The account that is signed in now; a window that was loaded before asks for it. */
export const GET = handler(async () => {
  const s = await apiSession();
  return s ? json({ account: s.user.id, firm: s.org.name }) : unauthorized();
});

/** Changes to the account of the same person in another company, without a new code. */
export const POST = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const { account } = await parseBody(req, z.object({ account: z.string().uuid() }));
  const db = await getDb();
  const to = await ownAccount(db, s, account);
  const token = await switchSession(db, s, to.user, clientIp(), headers().get('user-agent'));
  if (!token) return fail(401, 'Die Anmeldung ist abgelaufen. Bitte melde dich neu an.');
  const { name, options } = sessionCookieOptions();
  cookies().set(name, token, options);
  if (to.user.lang) rememberLang(to.user.lang);
  return json({ ok: true, redirect: homeOf(to.user) });
});
