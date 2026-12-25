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
