import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { isoDate } from '@/domain/fields';
import { addDays, eachDay, isoWeekday, toISODate } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { env } from './env';
import { fmtRange } from './format';
import { withUserLock } from './locks';
import { mailTo } from './mail';
import type { UserRow } from './org';
import { DEPUTIES_TODAY, getUser } from './repo';

/**
 * A deputy sees and decides for the team of somebody who is away what that person could, from the first to the last
 * day entered, under their own name. The right itself is in `visibleUsers`, who gets the mails in `leadsOf`.
 */
export interface Deputy {
  id: string;
  userId: string;
  name: string;
  deputyId: string;
  deputy: string;
  from: ISODate;
  to: ISODate;
  /** Without effect: one of the two is signed off or leads nobody any more. */
  void: 'deputy' | 'user' | null;
  /** Away on some of these days as well. */
  away: boolean;
}
/** Somebody with a team is away for some days and nobody stands in. */
export interface Gap {
  userId: string;
  name: string;
  from: ISODate;
  to: ISODate;
}
export interface Leader {
  id: string;
  name: string;
}

const LEADS = `role in ('manager','admin','owner') and active and deleted_at is null and email is not null`;
const MAX_DAYS = 366;
/** Shorter absences are not worth a hint, and further ones have time. */
const [GAP_DAYS, GAP_AHEAD] = [3, 60];

export async function listLeaders(db: DbClient, orgId: string): Promise<Leader[]> {
  return (await db.query<Leader>(`select id, name from zt_users where org_id = $1 and ${LEADS} order by name`, [orgId])).rows.sort(byName);
}

/** Current and coming ones: admins see all, others those they are part of. */
export async function listDeputies(db: DbClient, s: Session): Promise<Deputy[]> {
  const { rows } = await db.query<Deputy>(
    `select d.id, d.user_id as "userId", u.name, d.deputy_id as "deputyId", x.name as deputy, d.date_from as "from", d.date_to as "to",
            case when not (u.active and u.deleted_at is null and u.role in ('manager','admin','owner')) then 'user'
                 when not (x.active and x.deleted_at is null and x.role in ('manager','admin','owner')) then 'deputy' end as void,
            exists (select 1 from zt_absences a where a.org_id = d.org_id and a.user_id = d.deputy_id and a.deleted_at is null and a.status = 'approved' and not a.half_day and a.date_from <= d.date_to and a.date_to >= d.date_from) as away
       from zt_deputies d join zt_users u on u.id = d.user_id join zt_users x on x.id = d.deputy_id
      where d.org_id = $1 and d.date_to >= $2 and ($3 or $4 in (d.user_id, d.deputy_id)) order by d.date_from, u.name`,
    [s.org.id, toISODate(new Date(), s.org.time_zone), hasRole(s.user, 'admin'), s.user.id],
  );
  return rows;
}

/** Whom this person stands in for today; admins decide for everybody anyway. */
export async function standsInFor(db: DbClient, viewer: UserRow): Promise<Array<{ name: string; to: ISODate }>> {
  if (viewer.role !== 'manager') return [];
  return (await db.query<{ name: string; to: ISODate }>(`select away.name, d.date_to as "to" from ${DEPUTIES_TODAY} where d.deputy_id = $2 order by away.name`, [viewer.org_id, viewer.id, new Date().toISOString()])).rows.sort(byName);
}

export async function listGaps(db: DbClient, s: Session): Promise<Gap[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const until = addDays(today, GAP_AHEAD + MAX_DAYS);
  const { rows: people } = await db.query<Leader>(
    `select id, name from zt_users u where org_id = $1 and role in ('manager','admin','owner') and active and deleted_at is null and ($2 or id = $3)
        and exists (select 1 from zt_users t where t.org_id = $1 and t.manager_id = u.id and t.active and t.deleted_at is null) order by name`,
    [s.org.id, hasRole(s.user, 'admin'), s.user.id],
  );
  if (!people.length) return [];
  people.sort(byName);
  type Range = { user_id: string; date_from: ISODate; date_to: ISODate };
  const ids = people.map((p) => p.id);
  const { rows: off } = await db.query<Range>(`select user_id, date_from, date_to from zt_absences where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and status = 'approved' and not half_day and date_from <= $4 and date_to >= $3`, [s.org.id, ids, today, until]);
  const { rows: covered } = await db.query<Range>(`select d.user_id, d.date_from, d.date_to from zt_deputies d join zt_users x on x.id = d.deputy_id and x.active and x.deleted_at is null and x.role in ('manager','admin','owner') where d.org_id = $1 and d.user_id = any($2::uuid[]) and d.date_to >= $3`, [s.org.id, ids, today]);
  return people
    .flatMap((p) => uncovered(off.filter((r) => r.user_id === p.id), covered.filter((r) => r.user_id === p.id), today, until).map((r) => ({ userId: p.id, name: p.name, ...r })))
    .filter((g) => g.from <= addDays(today, GAP_AHEAD))
    .sort((a, b) => a.from.localeCompare(b.from))
    .slice(0, 5);
}
/** Stretches of days off without a deputy; a weekend between two of them does not part them. */
function uncovered(off: Array<{ date_from: ISODate; date_to: ISODate }>, covered: Array<{ date_from: ISODate; date_to: ISODate }>, first: ISODate, last: ISODate): Array<{ from: ISODate; to: ISODate }> {
  const within = (d: ISODate, ranges: typeof off) => ranges.some((r) => r.date_from <= d && r.date_to >= d);
  const runs: Array<{ from: ISODate; to: ISODate }> = [];
  let going = false;
  for (const d of eachDay(first, last)) {
    if (!within(d, covered) && within(d, off)) {
      if (going) runs[runs.length - 1].to = d;
      else runs.push({ from: d, to: d });
      going = true;
    } else if (within(d, covered) || isoWeekday(d) < 6) going = false;
  }
  return runs.filter((r) => addDays(r.from, GAP_DAYS - 1) <= r.to);
}

export const deputySchema = z.object({ id: z.string().uuid(), userId: z.string().uuid(), deputyId: z.string().uuid(), from: isoDate, to: isoDate });

/** Whether the mails about it went out; null when nobody had to be told. */
export type Told = 'sent' | 'failed' | null;
async function tell(s: Session, mails: Array<{ to: UserRow; subject: string; title: string; text: string }>): Promise<Told> {
  const due = mails.filter((m) => m.to.id !== s.user.id && m.to.active && m.to.email);
  const sent = [];
  for (const m of due) sent.push(await mailTo(s.org, m.to.email!, m.subject, m.title, m.text, 'deputy'));
  return !due.length ? null : sent.every(Boolean) ? 'sent' : 'failed';
}

export async function enterDeputy(db: DbClient, s: Session, actor: AuditActor, b: z.infer<typeof deputySchema>): Promise<{ told: Told }> {
  if (b.userId !== s.user.id && !hasRole(s.user, 'admin')) throw new ApiError(403, 'Für andere können nur Admins eine Vertretung eintragen.');
  if (b.userId === b.deputyId) throw new ApiError(400, 'Bitte eine andere Person als Vertretung wählen.');
  if (b.to < b.from) throw new ApiError(400, 'Das Ende liegt vor dem Beginn.');
  if (b.to < toISODate(new Date(), s.org.time_zone)) throw new ApiError(400, 'Dieser Zeitraum ist schon vorbei.');
  if (b.to >= addDays(b.from, MAX_DAYS)) throw new ApiError(400, 'Eine Vertretung kann höchstens ein Jahr dauern.');
  const [user, deputy] = [await getUser(db, s.org.id, b.userId), await getUser(db, s.org.id, b.deputyId)];
  const leads = (u: typeof user) => !!u?.active && hasRole(u, 'manager');
  if (!user || !leads(user)) throw new ApiError(400, 'Diese Person führt kein Team.');
  if (!deputy?.email || !leads(deputy)) throw new ApiError(400, 'Vertreten kann nur, wer selbst Vorgesetzte:r oder Admin ist.');
  const entered = await withUserLock(db, b.userId, async (c) => {
    const { rows: same } = await c.query<{ mine: boolean }>(
      `select org_id = $2 and user_id = $3 and deputy_id = $4 and date_from = $5 and date_to = $6 as mine from zt_deputies where id = $1`,
      [b.id, s.org.id, b.userId, b.deputyId, b.from, b.to],
    );
    // sent again after the answer was lost
    if (same[0]?.mine) return false;
    if (same[0]) throw new ApiError(409, 'Diese Vertretung wurde inzwischen geändert. Bitte die Seite neu laden.');
    const { rows: other } = await c.query<{ name: string; from: string; to: string }>(
      `select x.name, d.date_from as "from", d.date_to as "to" from zt_deputies d join zt_users x on x.id = d.deputy_id where d.org_id = $1 and d.user_id = $2 and d.date_from <= $4 and d.date_to >= $3 order by d.date_from limit 1`,
      [s.org.id, b.userId, b.from, b.to],
    );
    if (other[0]) throw new ApiError(409, `In dieser Zeit ist schon ${other[0].name} eingetragen (${fmtRange(other[0].from, other[0].to)}). Bitte das zuerst entfernen.`);
    await c.query(`insert into zt_deputies (id, org_id, user_id, deputy_id, date_from, date_to, created_by) values ($1,$2,$3,$4,$5,$6,$7)`, [b.id, s.org.id, b.userId, b.deputyId, b.from, b.to, s.user.id]);
    await audit(c, actor, s.org.id, 'deputy.create', 'user', b.userId, null, { deputy_id: b.deputyId, date_from: b.from, date_to: b.to });
    return true;
  });
  if (!entered) return { told: null };
  const [when, link] = [fmtRange(b.from, b.to), `Freigaben: ${env.appUrl}/admin/freigaben`];
  return {
    told: await tell(s, [
      { to: deputy, subject: `Vertretung für ${user.name}, ${when}`, title: 'Du bist als Vertretung eingetragen', text: `Du vertrittst ${user.name} (${when}). In dieser Zeit siehst und entscheidest du alles für das Team von ${user.name}: Anträge, Zeiten und Dienstplan.\n\n${link}` },
      { to: user, subject: `${deputy.name} vertritt dich, ${when}`, title: 'Deine Vertretung', text: `${s.user.name} hat ${deputy.name} als deine Vertretung eingetragen (${when}). ${deputy.name} sieht und entscheidet in dieser Zeit alles für dein Team: Anträge, Zeiten und Dienstplan.\n\n${link}` },
    ]),
  };
}

export async function removeDeputy(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<{ told: Told }> {
  const { rows } = await db.query<{ user_id: string }>(`select user_id from zt_deputies where org_id = $1 and id = $2`, [s.org.id, id]);
  if (!rows[0]) return { told: null }; // gone already
  if (rows[0].user_id !== s.user.id && !hasRole(s.user, 'admin')) throw new ApiError(403, 'Das können nur die vertretene Person und Admins.');
  const gone = await withUserLock(db, rows[0].user_id, async (c) => {
    const { rows: d } = await c.query<{ user_id: string; deputy_id: string; date_from: string; date_to: string }>(`delete from zt_deputies where org_id = $1 and id = $2 returning user_id, deputy_id, date_from, date_to`, [s.org.id, id]);
    if (d[0]) await audit(c, actor, s.org.id, 'deputy.delete', 'user', d[0].user_id, { deputy_id: d[0].deputy_id, date_from: d[0].date_from, date_to: d[0].date_to }, null);
    return d[0];
  });
  if (!gone || gone.date_to < toISODate(new Date(), s.org.time_zone)) return { told: null };
  const [user, deputy] = [await getUser(db, s.org.id, gone.user_id), await getUser(db, s.org.id, gone.deputy_id)];
  if (!user || !deputy) return { told: null };
  const when = fmtRange(gone.date_from, gone.date_to);
  return {
    told: await tell(s, [
      { to: deputy, subject: `Vertretung für ${user.name} entfernt`, title: 'Vertretung entfernt', text: `Deine Vertretung für ${user.name} (${when}) wurde entfernt.${deputy.role === 'manager' ? ' Für dieses Team entscheidest du nicht mehr.' : ''}` },
      { to: user, subject: `Vertretung durch ${deputy.name} entfernt`, title: 'Vertretung entfernt', text: `${s.user.name} hat deine Vertretung durch ${deputy.name} (${when}) entfernt.` },
    ]),
  };
}
