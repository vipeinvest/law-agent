import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { cleanName, isPlainName } from '@/domain/plain-name';
import { ApiError } from './api';
import type { Session } from './auth';
import { randomToken } from './crypto';
import { env, signupOpen } from './env';

/** Whoever does the wages for a company that registers through their link. */
export interface Adviser {
  token: string;
  email: string;
  /** As they want to be called; no company can change it. */
  name: string;
}

/** Payroll, and whoever runs a company: a tax adviser may have registered the own office first. */
const MAY = ['payroll', 'admin', 'owner'];
/** Valid as long as the mailbox has such an account in any company and was signed in with there. */
const VALID = `exists (select 1 from zt_users u join zt_orgs o on o.id = u.org_id where u.email = l.email and u.active and u.deleted_at is null and u.last_login_at is not null and u.role = any($1::text[]) and o.deleted_at is null)`;

/** The mailbox that was confirmed at the login, if it may invite. */
const mailboxOf = (s: Session) => (signupOpen() && MAY.includes(s.user.role) && s.user.email && s.confirmedEmail === s.user.email ? s.user.email : null);
export const mayInvite = (s: Session) => !!mailboxOf(s);

/** The own link, made when it is first looked at. */
export async function adviserLink(db: DbClient, s: Session): Promise<{ link: string; name: string; email: string } | null> {
  const email = mailboxOf(s);
  if (!email) return null;
  const name = cleanName(s.user.name);
  await db.query(`insert into zt_adviser_links (token, email, name) values ($1,$2,$3) on conflict (email) do nothing`, [randomToken(12), email, name.length > 1 && isPlainName(name) ? name : email]);
  const { rows } = await db.query<Adviser>(`select token, name from zt_adviser_links where email = $1`, [email]);
  return { link: `${env.appUrl}/registrieren?lohn=${rows[0].token}`, name: rows[0].name, email };
}

export const adviserNameSchema = z.object({ name: z.string().max(120).transform(cleanName).refine((s) => s.length > 1 && isPlainName(s)) });
/** How clients read who invites them. */
export async function renameAdviser(db: DbClient, s: Session, name: string): Promise<void> {
  const email = mailboxOf(s);
  const { rows } = email ? await db.query(`update zt_adviser_links set name = $2 where email = $1 returning token`, [email, name]) : { rows: [] };
  if (!rows.length) throw new ApiError(404, 'Den Einladungslink gibt es nicht. Bitte die Seite neu laden.');
}

/** Null for a link that was changed, or whose owner has no access anywhere any more. */
export async function adviserOf(db: DbClient, token: string): Promise<Adviser | null> {
  const { rows } = await db.query<Adviser>(`select l.token, l.email, l.name from zt_adviser_links l where l.token = $2 and ${VALID}`, [MAY, token]);
  return rows[0] ?? null;
}

/** Every night: links of people who have no access anywhere any more. */
export async function dropAdviserLinks(db: DbClient): Promise<void> {
  await db.query(`delete from zt_adviser_links l where not ${VALID}`, [MAY]);
}
