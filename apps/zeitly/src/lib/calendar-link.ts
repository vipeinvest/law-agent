import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { calendarFile } from '@/domain/ics';
import { overnight } from '@/domain/oncall';
import { placeText, siteName } from '@/domain/places';
import { addDays, localDateTimeToInstant, toISODate } from '@/domain/time';
import { isLang } from '@/i18n/core';
import { loadT } from '@/i18n/load';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { hmac, randomToken } from './crypto';
import { env } from './env';
import { inTx } from './locks';
import { getOrgById, type UserRow } from './org';
import { ownDuties } from './oncall';
import { orgPlaces } from './places';
import { listEntries, toEntry } from './repo';
import { planForDays } from './roster';

/** How far a calendar sees: the last days for looking something up, and what is usually planned ahead. */
const DAYS_BACK = 14;
const DAYS_AHEAD = 180;

export interface CalendarLink {
  created_at: string;
  used_at: string | null;
}
const hashOf = (token: string) => hmac(env.sessionSecret || 'dev', `calendar:${token}`);

export async function calendarLink(db: DbClient, userId: string): Promise<CalendarLink | null> {
  return (await db.query<CalendarLink>(`select created_at, used_at from zt_calendar_links where user_id = $1`, [userId])).rows[0] ?? null;
}

/** Only who is on a published roster has something to subscribe to. */
export async function isPlanned(db: DbClient, userId: string): Promise<boolean> {
  return (await db.query(`select 1 from zt_shifts where deleted_at is null and ((status = 'published' and user_id = $1) or published->>'userId' = $1::text) and date > current_date - 60 union all select 1 from zt_oncall where user_id = $1::uuid and date > current_date - 60 limit 1`, [userId])).rows.length > 0;
}

/** A new secret address for the own shifts; the one before ends with it. It can be read only now. */
export async function createCalendarLink(db: Db, s: Session, actor: AuditActor): Promise<string> {
  const token = randomToken();
  await inTx(db, async (c) => {
    await c.query(`insert into zt_calendar_links (user_id, org_id, token_hash) values ($1,$2,$3) on conflict (user_id) do update set token_hash = excluded.token_hash, created_at = now(), used_at = null`, [s.user.id, s.org.id, hashOf(token)]);
    await audit(c, actor, s.org.id, 'calendar.link', 'user', s.user.id, null, null);
  });
  return `${env.appUrl}/api/calendar/dienstplan.ics?k=${token}`;
}

export async function removeCalendarLink(db: Db, s: Session, actor: AuditActor): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query(`delete from zt_calendar_links where user_id = $1 returning user_id`, [s.user.id]);
    if (rows.length) await audit(c, actor, s.org.id, 'calendar.unlink', 'user', s.user.id, null, null);
  });
}

/**
 * The published shifts behind such an address, null when it is not valid any more. It ends up with whoever runs the
 * calendar, so it holds times and places only: no notes, no absences, nobody else.
 */
export async function calendarOf(db: DbClient, token: string): Promise<string | null> {
  const { rows } = await db.query<UserRow & { used_at: string | null }>(`select u.*, l.used_at from zt_calendar_links l join zt_users u on u.id = l.user_id where l.token_hash = $1 and u.active and u.deleted_at is null`, [hashOf(token)]);
  const user = rows[0];
  const org = user && (await getOrgById(db, user.org_id));
  if (!org) return null;
  const now = new Date().toISOString();
  if (!user.used_at || Date.now() - new Date(user.used_at).getTime() > 3600_000) await db.query(`update zt_calendar_links set used_at = now() where user_id = $1`, [user.id]);
  const t = await loadT(isLang(user.lang) ? user.lang : 'de');
  const today = toISODate(now, org.time_zone);
  const from = addDays(today, -DAYS_BACK);
  // what was worked stays, also when a day off was entered for the rest of the day
  const worked = (await listEntries(db, org.id, user.id, from, today)).map(toEntry);
  const plan = await planForDays(db, org, user.id, from, addDays(today, DAYS_AHEAD), worked);
  const usual = orgPlaces(org).standard;
  const host = new URL(env.appUrl).hostname;
  const events = Object.entries(plan).sort().flatMap(([date, day]) =>
    day.filter((p) => !p.absent).flatMap((p) => {
      const startAt = localDateTimeToInstant(date, p.start, org.time_zone);
      const endAt = localDateTimeToInstant(p.end > p.start ? date : addDays(date, 1), p.end, org.time_zone);
      if (endAt <= startAt) return []; // in the hour that is missing when summer time begins
      return { uid: `${p.shiftId}@${host}`, startAt, endAt, title: t('Dienst: {firm}', { firm: org.name }), place: p.location === usual && siteName(p.location) === null ? undefined : placeText(p.location, t), text: [p.project, p.breakMinutes && t('Pause {time}', { time: t('{n} min', { n: p.breakMinutes }) })].filter(Boolean).join(' · ') || undefined };
    }),
  );
  const duties = (await ownDuties(db, { user, org }, from, addDays(today, DAYS_AHEAD))).filter((d) => d.state !== 'off').map((d) => ({ uid: `ruf-${d.date}-${user.id}@${host}`, startAt: localDateTimeToInstant(d.date, d.start, org.time_zone), endAt: localDateTimeToInstant(overnight(d) ? addDays(d.date, 1) : d.date, d.end, org.time_zone), title: t('Rufbereitschaft: {firm}', { firm: org.name }) }));
  return calendarFile(t('Dienst: {firm}', { firm: org.name }), [...events, ...duties.filter((d) => d.endAt > d.startAt)], now);
}
