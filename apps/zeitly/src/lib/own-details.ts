import 'server-only';
import { getDb } from '@/db/client';
import type { Lang } from '@/i18n/core';
import { audit } from './audit';
import type { UserRow } from './org';

/** The person's own choice, in the profile or on the login page. */
export async function saveLang(user: Pick<UserRow, 'id' | 'org_id' | 'email' | 'lang'>, lang: Lang, ip: string | null): Promise<void> {
  if (user.lang === lang) return;
  const db = await getDb();
  await db.query(`update zt_users set lang = $3, updated_at = now() where org_id = $1 and id = $2`, [user.org_id, user.id, lang]);
  await audit(db, { id: user.id, email: user.email, ip }, user.org_id, 'user.language', 'user', user.id, { lang: user.lang ?? null }, { lang });
}

/** The log says that there is a number, not which one: whoever takes it out wants it gone. */
export const forLog = <T extends Partial<Pick<UserRow, 'phone'>>>(user: T): T => ({ ...user, phone: user.phone ? 'hinterlegt' : null });

/** Their own number, or none any more. */
export async function savePhone(user: Pick<UserRow, 'id' | 'org_id' | 'email' | 'phone'>, phone: string | null, ip: string | null): Promise<void> {
  if ((user.phone ?? null) === phone) return;
  const db = await getDb();
  await db.query(`update zt_users set phone = $3, updated_at = now() where org_id = $1 and id = $2`, [user.org_id, user.id, phone]);
  await audit(db, { id: user.id, email: user.email, ip }, user.org_id, 'user.phone', 'user', user.id, forLog({ phone: user.phone }), forLog({ phone }));
}
