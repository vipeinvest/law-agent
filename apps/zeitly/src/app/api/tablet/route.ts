import { cookies } from 'next/headers';
import { getDb } from '@/db/client';
import { handler, json } from '@/lib/api';
import { currentTablet, tabletCookieOptions, tabletPeople, TABLET_COOKIE } from '@/lib/tablet';
import { notConnected } from '@/lib/tablet-errors';

export const dynamic = 'force-dynamic';

/** The names for the screen. Asked regularly, which also keeps the connection alive. */
export const GET = handler(async () => {
  const t = await currentTablet();
  if (!t) return notConnected();
  cookies().set(TABLET_COOKIE, cookies().get(TABLET_COOKIE)!.value, tabletCookieOptions());
  return json({ now: new Date().toISOString(), people: (await tabletPeople(await getDb(), t.org)).map((p) => ({ id: p.user.id, name: p.label })) });
});
