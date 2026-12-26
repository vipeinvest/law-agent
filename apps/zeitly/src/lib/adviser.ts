import 'server-only';
import type { DbClient } from '@/db/client';
import type { Session } from './auth';
import { hmac, safeEqual } from './crypto';
import { env, signupOpen } from './env';
import type { UserRow } from './org';

/** Whoever does the wages for a company that registers through their link. */
export type Adviser = Pick<UserRow, 'id' | 'name'> & { email: string };

/** Payroll, and whoever runs a company: a tax adviser may have registered the own office first. */
const MAY = ['payroll', 'admin', 'owner'];
const FROM = `zt_users u join zt_orgs o on o.id = u.org_id where u.active and u.deleted_at is null and u.last_login_at is not null and u.role = any($1::text[]) and o.deleted_at is null`;

/** The address belongs to it: when somebody else enters another one, the link is no longer valid. */
const tokenOf = (a: Pick<Adviser, 'id' | 'email'>) => `${a.id}.${hmac(env.sessionSecret || 'dev', `adviser:${a.id}:${a.email}`).slice(0, 24)}`;

/** The link for clients, for a mailbox that was confirmed at the login. The same one in all companies of the person. */
export async function adviserLink(db: DbClient, s: Session): Promise<{ link: string; name: string; email: string } | null> {
  if (!signupOpen() || !MAY.includes(s.user.role) || !s.user.email || s.confirmedEmail !== s.user.email) return null;
  const { rows } = await db.query<Adviser>(`select u.id, u.name, u.email from ${FROM} and u.email = $2 order by u.created_at, u.id limit 1`, [MAY, s.user.email]);
  return rows[0] ? { link: `${env.appUrl}/registrieren?lohn=${tokenOf(rows[0])}`, name: rows[0].name, email: rows[0].email } : null;
}

/** Null for a link that was changed, or whose owner has no access any more. */
export async function adviserOf(db: DbClient, token: string): Promise<Adviser | null> {
  const [, id] = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.[0-9a-f]{24}$/.exec(token) ?? [];
  if (!id) return null;
  const { rows } = await db.query<Adviser>(`select u.id, u.name, u.email from ${FROM} and u.id = $2 and u.email is not null`, [MAY, id]);
  return rows[0] && safeEqual(token, tokenOf(rows[0])) ? rows[0] : null;
}
