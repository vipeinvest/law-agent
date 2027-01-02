import { getDb } from '@/db/client';
import { fail, handler, json } from '@/lib/api';
import { clientIp } from '@/lib/auth';
import { assertOpen, requestSignup, signupSchema } from '@/lib/signup';

export const dynamic = 'force-dynamic';

const FIELDS: Record<string, string> = {
  company: 'Bitte den Firmennamen angeben, ohne Internetadresse.',
  name: 'Bitte deinen Vor- und Nachnamen angeben.',
  email: 'Bitte eine gültige E-Mail-Adresse angeben.',
  weeklyMinutes: 'Bitte die Wochenstunden angeben, 20 bis 40.',
  accepted: 'Bitte die Bedingungen bestätigen.',
};

export const POST = handler(async (req) => {
  assertOpen();
  const b = signupSchema.safeParse(await req.json().catch(() => null));
  if (!b.success) return fail(400, FIELDS[String(b.error.issues[0].path[0])] ?? 'Eingaben unvollständig.');
  return json(await requestSignup(await getDb(), b.data, clientIp()));
});
