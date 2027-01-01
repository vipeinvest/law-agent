import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { isoDate } from '@/domain/fields';
import { toISODate } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { listDepartments } from './departments';
import { standsInFor } from './deputies';
import { env } from './env';
import { inTx } from './locks';
import { de, isLang, type T } from '@/i18n/core';
import { loadT } from '@/i18n/load';
import { escapeHtml, layout, sendMail } from './mail';
import type { OrgRow, UserRow } from './org';
import { usesClock, visibleUsers } from './repo';

/** A notice as its recipient sees it. */
export interface Notice {
  id: string;
  title: string;
  body: string;
  from: string | null;
  createdAt: string;
  readAt: string | null;
}
export interface SentNotice {
  id: string;
  title: string;
  body: string;
  audience: string;
  from: string | null;
  createdAt: string;
  showUntil: string | null;
  /** Withdrawn or past its last day: nobody is shown it any more. */
  over: boolean;
  read: Array<{ name: string; at: string }>;
  open: string[];
  /** Is shown it nowhere, having neither a login nor a PIN for the tablet, and has to be told in person. */
  unreachable: string[];
  /** Who was to get a mail and did not. */
  mailFailed: string[];
  mailLimit: boolean;
}

/** Without the name: that stands with the recipient and goes when the person is anonymised. */
const ONE = '1 ausgewählte Person';

/** The id comes from the page, so a notice sent twice by a bad connection is there once. */
export const noticeSchema = z.object({
  id: z.string().uuid(),
  title: z.string().trim().min(1, 'Bitte einen Betreff angeben.').max(100),
  body: z.string().trim().min(1, 'Bitte einen Text angeben.').max(3000),
  showUntil: isoDate.nullable().default(null),
  to: z.discriminatedUnion('kind', [z.object({ kind: z.literal('all') }), z.object({ kind: z.literal('department'), id: z.string().uuid() }), z.object({ kind: z.literal('people'), ids: z.array(z.string().uuid()).min(1, 'Bitte mindestens eine Person auswählen.').max(2000) })]),
  mail: z.boolean().default(false),
});

/** Whom somebody can write to. Payroll is often an office outside the company and has no page that shows notices. */
export async function noticePeople(db: DbClient, s: Session): Promise<UserRow[]> {
  return (await visibleUsers(db, s.user)).filter((u) => u.id !== s.user.id && u.role !== 'payroll');
}

export async function sendNotice(db: DbClient, s: Session, actor: AuditActor, b: z.output<typeof noticeSchema>): Promise<{ count: number }> {
  if (b.showUntil && b.showUntil < toISODate(new Date(), s.org.time_zone)) throw new ApiError(400, 'Der letzte Tag liegt schon in der Vergangenheit.');
  const people = await noticePeople(db, s);
  let to = people;
  let audience = hasRole(s.user, 'admin') ? 'Alle' : ['Mein Team', ...(await standsInFor(db, s.user)).map((x) => `Team von ${x.name}`)].join(' und ');
  if (b.to.kind === 'department') {
    const { id } = b.to;
    const d = (await listDepartments(db, s.org.id)).find((x) => x.id === id);
    if (!d) throw new ApiError(404, 'Abteilung nicht gefunden.');
    to = people.filter((u) => u.department_id === id);
    audience = d.name;
  } else if (b.to.kind === 'people') {
    const ids = new Set(b.to.ids);
    to = people.filter((u) => ids.has(u.id));
    if (to.length !== ids.size) throw new ApiError(404, 'Eine ausgewählte Person gibt es nicht mehr oder sie gehört nicht zu deinem Team. Bitte die Seite neu laden.');
    audience = to.length === 1 ? ONE : `${to.length} ausgewählte Personen`;
  }
  if (!to.length) throw new ApiError(400, 'In dieser Auswahl ist niemand.');
  const added = await inTx(db, async (c) => {
    const { rows } = await c.query(`insert into zt_notices (id, org_id, title, body, audience, show_until, created_by) values ($1,$2,$3,$4,$5,$6,$7) on conflict (id) do nothing returning id`, [b.id, s.org.id, b.title, b.body, audience, b.showUntil, s.user.id]);
    if (!rows.length) return false;
    await c.query(`insert into zt_notice_recipients (notice_id, user_id, mail) select $1, u.id, case when $3 and u.email is not null then 'open' end from zt_users u where u.id = any($2::uuid[])`, [b.id, to.map((u) => u.id), b.mail]);
    // the log is kept longer than the notice, so it does not repeat what was written
    await audit(c, actor, s.org.id, 'notice.send', 'notice', b.id, null, { recipients: to.length });
    return true;
  });
  if (!added) {
    // the same again is fine; whatever was changed meanwhile did not reach anybody
    const { rows } = await db.query(
      `select 1 from zt_notices n where n.id = $1 and n.org_id = $2 and n.created_by = $3 and n.title = $4 and n.body = $5 and n.show_until is not distinct from $6::date
          and (select array_agg(user_id order by user_id) from zt_notice_recipients where notice_id = n.id) = (select array_agg(x order by x) from unnest($7::uuid[]) x)
          and ($8 = exists (select 1 from zt_notice_recipients where notice_id = n.id and mail is not null) or not $9)`,
      [b.id, s.org.id, s.user.id, b.title, b.body, b.showUntil, to.map((u) => u.id), b.mail, to.some((u) => u.email)],
    );
    if (!rows.length) throw new ApiError(409, 'Diese Mitteilung wurde schon mit dem früheren Inhalt gesendet. Bitte die Seite neu laden und nachsehen.');
  }
  return { count: to.length };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** In whose name a notice goes out: a person, or the company when the app writes by itself. */
export interface Sender {
  org: OrgRow;
  user: { name: string; email: string | null };
}
/** Sends the mails of a notice one after the other, after the answer to the writer; the page shows who got none. Says how many did not go out. */
export async function mailNotice(db: DbClient, s: Sender, id: string): Promise<number> {
  let unsent = 0;
  // taken one by one, so two servers never send the same
  for (;;) {
    const { rows } = await db.query<{ user_id: string; email: string; lang: string | null; title: string; body: string }>(
      `update zt_notice_recipients r set mail = 'failed' from zt_users u, zt_notices n
        where u.id = r.user_id and n.id = r.notice_id and n.org_id = $1 and n.id = $2 and n.withdrawn_at is null and u.email is not null and r.mail = 'open'
          and r.user_id = (select user_id from zt_notice_recipients where notice_id = $2 and mail = 'open' order by user_id limit 1 for update skip locked)
        returning r.user_id, u.email, u.lang, n.title, n.body`,
      [s.org.id, id],
    );
    const r = rows[0];
    if (!r) return unsent;
    const send = () => mailOne(s, r);
    let result = await send();
    if (!result.ok && /rate.?limit|too many|429/i.test(result.error ?? '')) {
      await wait(2000);
      result = await send();
    }
    if (!result.ok) unsent++;
    await db.query(`update zt_notice_recipients set mail = $3 where notice_id = $1 and user_id = $2`, [id, r.user_id, result.ok ? 'sent' : result.error?.startsWith('In der Testphase') ? 'limit' : 'failed']);
    if (env.resendApiKey) await wait(500); // the provider takes about two a second
  }
}

/** What somebody wrote goes out as it is; only the line about confirming is ours. */
async function mailOne(s: Sender, r: { email: string; lang: string | null; title: string; body: string }) {
  const theme = s.org.theme as { appName?: string; primary?: string } | null;
  const own = await loadT(isLang(r.lang) ? r.lang : 'de');
  const link = `${env.appUrl}/app/mitteilungen`;
  const confirm = (t: T) => t('Bitte in der App als gelesen bestätigen: {link}', { link });
  const text = `${r.body}\n\n${s.user.name}\n\n${[...new Set([confirm(own), confirm(de)])].join('\n')}`;
  return sendMail({ to: r.email, replyTo: s.user.email ?? undefined, subject: `${r.title} – ${s.org.name}`, text, html: layout(r.title, `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`, { name: theme?.appName || s.org.name, color: theme?.primary }, own), template: 'notice', orgId: s.org.id });
}

const SHOWN = `n.withdrawn_at is null and (n.show_until is null or n.show_until >= $3::date)`;

/** What this person was told, newest first. */
export async function noticesFor(db: DbClient, org: OrgRow, userId: string, opts: { unread?: boolean } = {}): Promise<Notice[]> {
  const { rows } = await db.query<{ id: string; title: string; body: string; name: string | null; created_at: string; read_at: string | null }>(
    `select n.id, n.title, n.body, u.name, n.created_at, r.read_at from zt_notice_recipients r join zt_notices n on n.id = r.notice_id left join zt_users u on u.id = n.created_by
      where n.org_id = $1 and r.user_id = $2 and ${SHOWN} ${opts.unread ? 'and r.read_at is null' : ''} order by n.created_at desc limit 100`,
    [org.id, userId, toISODate(new Date(), org.time_zone)],
  );
  return rows.map((r) => ({ id: r.id, title: r.title, body: r.body, from: r.name, createdAt: r.created_at, readAt: r.read_at }));
}

/** The first time counts. One that was withdrawn meanwhile may still be confirmed by whoever has it in front of them. */
export async function markRead(db: DbClient, org: OrgRow, userId: string, id: string): Promise<void> {
  const { rows } = await db.query(`update zt_notice_recipients r set read_at = coalesce(r.read_at, now()) from zt_notices n where n.id = r.notice_id and n.org_id = $1 and r.user_id = $2 and n.id = $3 returning n.id`, [org.id, userId, id]);
  if (!rows.length) throw new ApiError(404, 'Diese Mitteilung gibt es nicht mehr.');
}

/** Payroll has no page that shows notices; whoever has no login sees them on the tablet, with a PIN. */
export const seesNotices = (u: UserRow, pin: boolean, org: OrgRow) => u.role !== 'payroll' && (!!u.email || (pin && usesClock(u, org)));

/** What was sent, running ones first, of the others the last 30: admins see everything of the company, managers what they wrote themselves. Reminders of old vacation stand with the vacation. */
export async function sentNotices(db: DbClient, s: Session): Promise<SentNotice[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const { rows } = await db.query<{ id: string; title: string; body: string; audience: string; name: string | null; created_at: string; show_until: string | null; over: boolean }>(
    `select * from (
       select x.*, row_number() over (partition by x.over order by x.created_at desc) as nr from (
         select n.id, n.title, n.body, n.audience, u.name, n.created_at, n.show_until, not (${SHOWN}) as over from zt_notices n left join zt_users u on u.id = n.created_by
          where n.org_id = $1 and n.vacation_year is null and ($2::uuid is null or n.created_by = $2)) x) y
      where not over or nr <= 30 order by over, created_at desc`,
    [s.org.id, hasRole(s.user, 'admin') ? null : s.user.id, today],
  );
  const { rows: people } = await db.query<UserRow & { notice_id: string; read_at: string | null; mail: string | null; sending: boolean; pin: boolean }>(
    `select u.*, r.notice_id, r.read_at, r.mail, n.created_at > now() - interval '15 minutes' as sending, exists (select 1 from zt_pins p where p.user_id = u.id) as pin
       from zt_notice_recipients r join zt_notices n on n.id = r.notice_id join zt_users u on u.id = r.user_id
      where r.notice_id = any($1::uuid[]) and (r.read_at is not null or (u.active and u.deleted_at is null)) order by u.name`,
    [rows.map((r) => r.id)],
  );
  const shown = (p: (typeof people)[number]) => seesNotices(p, p.pin, s.org);
  return rows.map((r) => {
    const mine = people.filter((p) => p.notice_id === r.id).sort(byName);
    const unread = mine.filter((p) => !p.read_at);
    // still "open" after a while: the server was restarted in between
    const noMail = mine.filter((p) => p.mail === 'failed' || p.mail === 'limit' || (p.mail === 'open' && !p.sending));
    return {
      id: r.id, title: r.title, body: r.body, audience: r.audience === ONE && mine[0] ? mine[0].name : r.audience, from: r.name, createdAt: r.created_at, showUntil: r.show_until, over: r.over,
      read: mine.filter((p) => p.read_at).map((p) => ({ name: p.name, at: p.read_at! })),
      open: unread.filter(shown).map((p) => p.name),
      unreachable: unread.filter((p) => !shown(p)).map((p) => p.name),
      mailFailed: noMail.map((p) => p.name),
      mailLimit: noMail.some((p) => p.mail === 'limit'),
    };
  });
}

/** What a notice said is no longer so for these people; without anybody else it is withdrawn. */
export async function dropFromNotice(c: DbClient, orgId: string, id: string, userIds: string[]): Promise<void> {
  const { rows } = await c.query<{ others: boolean }>(`select exists (select 1 from zt_notice_recipients where notice_id = n.id and user_id <> all($3::uuid[])) as others from zt_notices n where n.id = $2 and n.org_id = $1`, [orgId, id, userIds]);
  if (!rows[0]) return;
  if (rows[0].others) await c.query(`delete from zt_notice_recipients where notice_id = $1 and user_id = any($2::uuid[])`, [id, userIds]);
  else await c.query(`update zt_notices set withdrawn_at = now() where id = $1 and withdrawn_at is null`, [id]);
}

/** Takes it off the pages of the recipients; who had read it stays on record. Not for reminders of old vacation, which are kept as proof. */
export async function withdrawNotice(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query<{ withdrawn_at: string | null }>(`select withdrawn_at from zt_notices where org_id = $1 and id = $2 and vacation_year is null and ($3::uuid is null or created_by = $3) for update`, [s.org.id, id, hasRole(s.user, 'admin') ? null : s.user.id]);
    if (!rows[0]) throw new ApiError(404, 'Mitteilung nicht gefunden.');
    if (rows[0].withdrawn_at) return;
    await c.query(`update zt_notices set withdrawn_at = now() where id = $1`, [id]);
    await audit(c, actor, s.org.id, 'notice.withdraw', 'notice', id, null, null);
  });
}
