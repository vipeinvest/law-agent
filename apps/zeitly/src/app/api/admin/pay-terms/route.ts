import { getDb } from '@/db/client';
import { dropPayTerms, dropPayTermsSchema, payTermsSchema, savePayTerms } from '@/lib/all-in';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { seesPayItems } from '@/lib/pay-items';

export const dynamic = 'force-dynamic';

/** What an all-in salary is made of. The payroll office knows it best, so it may enter it as well. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s || !seesPayItems(s.user)) return unauthorized();
  await savePayTerms(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, payTermsSchema));
  return json({ ok: true });
});
export const DELETE = handler(async (req) => {
  const s = await apiSession();
  if (!s || !seesPayItems(s.user)) return unauthorized();
  await dropPayTerms(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, dropPayTermsSchema));
  return json({ ok: true });
});
