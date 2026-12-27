import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { isLang } from '@/i18n/core';
import { loadT } from '@/i18n/load';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hmac, randomToken } from './crypto';
import { env } from './env';
import { inTx } from './locks';
import { countEvent, tooMany } from './rate-limit';
import type { OrgRow, UserRow } from './org';

export const JOIN_DAYS = 14;
export const JOIN_GONE = 'Dieser Link gilt nicht mehr. Bitte deinen Betrieb um einen neuen.';
const hashOf = (token: string) => hmac(env.sessionSecret || 'dev', `join:${token}`);
/** Only who has no address yet: with one there is the usual invitation. */
const OPEN = `l.expires_at > now() and u.active and u.deleted_at is null and u.email is null and u.role = 'employee' and o.deleted_at is null`;

/** A new link for somebody without an address and the message to send it with; the one before ends with it. */
export async function createJoinLink(db: Db, org: OrgRow, actor: AuditActor, userId: string): Promise<{ link: string; text: string }> {
  const token = randomToken();
  const link = `${env.appUrl}/einladung#${token}`; // behind the # it reaches neither the server's log nor the preview of a messenger
  const user = await inTx(db, async (c) => {
    const { rows } = await c.query<UserRow>(`select * from zt_users where org_id = $1 and id = $2 and active and deleted_at is null for update`, [org.id, userId]);
    if (!rows[0]) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
    if (rows[0].email) throw new ApiError(409, `Für ${rows[0].name} ist schon eine E-Mail-Adresse hinterlegt. Bitte die Seite neu laden und normal einladen.`);
    await c.query(`insert into zt_join_links (user_id, org_id, token_hash, expires_at) values ($1,$2,$3, now() + ($4 || ' days')::interval) on conflict (user_id) do update set token_hash = excluded.token_hash, created_at = now(), expires_at = excluded.expires_at`, [userId, org.id, hashOf(token), String(JOIN_DAYS)]);
    await audit(c, actor, org.id, 'user.join_link', 'user', userId, null, null);
    return rows[0];
  });
  const t = await loadT(isLang(user.lang) ? user.lang : 'de');
  const app = org.theme?.appName || 'Fairhours';
  return { link, text: [t('Hallo {name},', { name: user.name }), t('{org} erfasst Arbeitszeiten ab sofort mit {app}.', { org: org.name, app }), t('Hier richtest du deinen Zugang ein: {link}', { link }), t('Der Link ist nur für dich und gilt {n} Tage.', { n: JOIN_DAYS })].join('\n') };
}

export type Joining = UserRow & { org_name: string; trial: boolean };

/** Whom a link is for; null when it was used, replaced or is too old. */
export async function joining(db: DbClient, token: string): Promise<Joining | null> {
  const { rows } = await db.query<Joining>(`select u.*, o.name as org_name, o.trial_ends_at is not null as trial from zt_join_links l join zt_users u on u.id = l.user_id join zt_orgs o on o.id = u.org_id where l.token_hash = $1 and ${OPEN}`, [hashOf(token)]);
  return rows[0] ?? null;
}

/** The mails go to addresses that anybody can enter, so a link and a company only bring about a few of them. */
export async function limitJoinCodes(db: DbClient, who: Joining): Promise<void> {
  const day = 24 * 60;
  const wait = (await countEvent(db, `join:${who.id}`, { max: 10, windowMinutes: day })) || (await countEvent(db, `join:org:${who.org_id}`, { max: who.trial ? 60 : 500, windowMinutes: day }));
  if (wait) throw tooMany('Zu viele Codes angefordert.', wait);
}

/** The address has just been confirmed with a code: from now on the person signs in with it. Uses the link up. */
export async function join(c: DbClient, token: string, email: string, ip: string | null): Promise<UserRow> {
  const { rows: used } = await c.query<{ user_id: string }>(`delete from zt_join_links l using zt_users u, zt_orgs o where l.token_hash = $1 and u.id = l.user_id and o.id = u.org_id and ${OPEN} returning l.user_id`, [hashOf(token)]);
  if (!used[0]) throw new ApiError(410, JOIN_GONE);
  const { rows } = await c.query<UserRow>(`update zt_users u set email = $2, updated_at = now() where id = $1 and email is null and not exists (select 1 from zt_users x where x.org_id = u.org_id and x.email = $2) returning *`, [used[0].user_id, email]);
  if (!rows[0]) {
    const { rows: off } = await c.query(`select 1 from zt_users x join zt_users me on me.org_id = x.org_id where me.id = $1 and x.email = $2 and not x.active`, [used[0].user_id, email]);
    if (off.length) throw new ApiError(409, 'Zu dieser E-Mail-Adresse gibt es in dieser Firma ein abgeschaltetes Konto. Bitte nimm eine andere, oder lass es von deinem Betrieb wieder einschalten.');
    throw new ApiError(409, 'Mit dieser E-Mail-Adresse gibt es in dieser Firma schon einen Zugang. Bitte nimm eine andere, oder melde dich mit dieser an.');
  }
  await audit(c, { id: rows[0].id, email, ip }, rows[0].org_id, 'user.join', 'user', rows[0].id, { email: null }, { email });
  return rows[0];
}
