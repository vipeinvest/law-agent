import { getDb } from '@/db/client';
import { adviserNameSchema, renameAdviser } from '@/lib/adviser';
import { fail, handler, json, unauthorized } from '@/lib/api';
import { apiSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** The name that clients read when they open the invitation link. */
export const PATCH = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const b = adviserNameSchema.safeParse(await req.json().catch(() => null));
  if (!b.success) return fail(400, 'Bitte einen Namen ohne Internetadresse angeben.');
  await renameAdviser(await getDb(), s, b.data.name);
  return json({ name: b.data.name });
});
