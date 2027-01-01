import 'server-only';
import type { Lang } from '@/i18n/core';
import { randomInt } from 'node:crypto';
import { cookies } from 'next/headers';
import { byName } from '@/domain/by-name';
import { addDays, minutesBetween, toISODate } from '@/domain/time';
import { siteName } from '@/domain/places';
import type { EntryLocation } from '@/domain/types';
import { getDb, type DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import type { ServerClock } from './clock';
import { ipBucket, isCloudflare } from './client-ip';
import { hmac, randomToken, safeEqual } from './crypto';
import { env } from './env';
import { inTx } from './locks';
import { noticesFor, type Notice } from './notices';
import { orgPlaces, placeFor } from './places';
import { getOrgById, type OrgRow, type UserRow } from './org';
import { clearEvents, countEvent, tooMany, uncountEvent } from './rate-limit';
import { getTimer, listEntries, listProjects, usesClock } from './repo';
import { mayAddProject, recentProjects, staffProjects } from './staff-projects';
import { restOver } from './resting';
import { planForDays, shiftNow } from './roster';
import { assertCanManage } from './team';
import { timerState } from './timer';
import { leaveDecided } from './tablet-leave';
import { timesDecided } from './tablet-times';

/** A tablet that several people share for clocking. It has a key of its own and is nobody's login. */
export const TABLET_COOKIE = 'zt_tablet';
export const MAX_TABLETS = 50;
const CODE_MINUTES = 30;
/** No letters and digits that look alike; 32 of them, so 8 give 40 bits. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const keyed = (what: string) => hmac(env.sessionSecret || 'dev', what);
const codeHash = (code: string) => keyed(`tablet-code:${code}`);
const tokenHash = (token: string) => keyed(`tablet:${token}`);
const pinHash = (userId: string, pin: string) => keyed(`pin:${userId}:${pin}`);

export interface TabletRow {
  id: string;
  org_id: string;
  name: string;
  code_expires_at: string | null;
  paired_at: string | null;
  last_seen_at: string | null;
  /** Where it stands: bookings made here say this place. Null = the standard of the company. */
  location: EntryLocation | null;
}
const TABLET_COLS = 'id, org_id, name, code_expires_at, paired_at, last_seen_at, location';

export async function listTablets(db: DbClient, orgId: string): Promise<TabletRow[]> {
  return (await db.query<TabletRow>(`select ${TABLET_COLS} from zt_tablets where org_id = $1 order by name, created_at`, [orgId])).rows.sort(byName);
}

/** Code to type in on the tablet: for a new one, or for a known one that lost its connection (that one goes on until the code is used). */
export async function createPairingCode(db: DbClient, s: Session, actor: AuditActor, t: { id?: string; name?: string; location?: EntryLocation | null }): Promise<{ id: string; code: string; minutes: number }> {
  const code = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
  return inTx(db, async (c) => {
    let id = t.id;
    if (id) {
      const { rows } = await c.query(`update zt_tablets set code_hash = $3, code_expires_at = now() + ($4 || ' minutes')::interval where org_id = $1 and id = $2 returning id`, [s.org.id, id, codeHash(code), String(CODE_MINUTES)]);
      if (!rows.length) throw new ApiError(404, 'Dieses Tablet gibt es nicht mehr.');
    } else {
      if (!t.name) throw new ApiError(400, 'Bitte einen Namen angeben.');
      await c.query(`select id from zt_orgs where id = $1 for update`, [s.org.id]);
      if ((await listTablets(c, s.org.id)).length >= MAX_TABLETS) throw new ApiError(409, `Mehr als ${MAX_TABLETS} Tablets sind nicht möglich. Bitte zuerst eines entfernen.`);
      const { rows } = await c.query<{ id: string }>(`insert into zt_tablets (org_id, name, code_hash, code_expires_at, created_by, location) values ($1,$2,$3, now() + ($4 || ' minutes')::interval, $5, $6) returning id`, [s.org.id, t.name, codeHash(code), String(CODE_MINUTES), s.user.id, t.location ? placeFor(s.org, t.location) : null]);
      id = rows[0].id;
    }
    await audit(c, actor, s.org.id, 'tablet.code', 'tablet', id, null, { name: t.name });
    return { id, code: `${code.slice(0, 4)}-${code.slice(4)}`, minutes: CODE_MINUTES };
  });
}

/** Bookings that begin at this tablet from now on say this place. */
export async function setTabletPlace(db: DbClient, s: Session, actor: AuditActor, id: string, location: EntryLocation | null): Promise<void> {
  if (location) location = placeFor(s.org, location);
  await inTx(db, async (c) => {
    const { rows } = await c.query<TabletRow>(`select ${TABLET_COLS} from zt_tablets where org_id = $1 and id = $2 for update`, [s.org.id, id]);
    if (!rows[0]) throw new ApiError(404, 'Dieses Tablet gibt es nicht mehr.');
    await c.query(`update zt_tablets set location = $2 where id = $1`, [id, location]);
    await audit(c, actor, s.org.id, 'tablet.place', 'tablet', id, { name: rows[0].name, location: rows[0].location }, { location });
  });
}

export async function removeTablet(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<void> {
  const { rows } = await db.query<{ name: string }>(`delete from zt_tablets where org_id = $1 and id = $2 returning name`, [s.org.id, id]);
  if (rows[0]) await audit(db, actor, s.org.id, 'tablet.remove', 'tablet', id, { name: rows[0].name }, null);
}

/** The code turns this device into the tablet it was made for; the key goes into the cookie. */
export async function pairTablet(db: DbClient, codeRaw: string, ip: string | null): Promise<{ token: string; name: string }> {
  if (ip && !isCloudflare(ip)) {
    const wait = await countEvent(db, `tablet:ip:${ipBucket(ip)}`, { max: 30, windowMinutes: 60 });
    if (wait) throw tooMany('Zu viele Versuche von diesem Internetanschluss.', wait);
  }
  const code = codeRaw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const token = randomToken(32);
  return inTx(db, async (c) => {
    const { rows } = await c.query<TabletRow>(
      `update zt_tablets t set token_hash = $2, code_hash = null, code_expires_at = null, paired_at = now(), last_seen_at = now()
        from zt_orgs o where o.id = t.org_id and o.deleted_at is null and t.code_hash = $1 and t.code_expires_at > now() returning t.id, t.org_id, t.name`,
      [codeHash(code), tokenHash(token)],
    );
    const t = rows[0];
    if (!t) throw new ApiError(400, 'Dieser Code gilt nicht (mehr). Bitte in der Verwaltung unter „Stempeluhr“ einen neuen erstellen.');
    await audit(c, { id: null, email: null, ip }, t.org_id, 'tablet.pair', 'tablet', t.id, null, { name: t.name });
    return { token, name: t.name };
  });
}

export interface Tablet {
  id: string;
  name: string;
  location: EntryLocation | null;
  org: OrgRow;
}
/** The tablet that sends the request, or null when it is not (or no longer) connected. */
export async function currentTablet(): Promise<Tablet | null> {
  const token = cookies().get(TABLET_COOKIE)?.value;
  if (!token) return null;
  const db = await getDb();
  const { rows } = await db.query<TabletRow>(`select ${TABLET_COLS} from zt_tablets where token_hash = $1`, [tokenHash(token)]);
  const org = rows[0] && (await getOrgById(db, rows[0].org_id));
  if (!org) return null;
  db.query(`update zt_tablets set last_seen_at = now() where id = $1 and last_seen_at < now() - interval '10 minutes'`, [rows[0].id]).catch(() => undefined);
  return { id: rows[0].id, name: rows[0].name, location: rows[0].location, org };
}
/** Browsers keep a cookie for 400 days at most; the tablet renews it by itself. */
export function tabletCookieOptions() {
  return { httpOnly: true, sameSite: 'lax' as const, secure: env.appUrl.startsWith('https://'), path: '/', maxAge: 400 * 86400 };
}

export interface ClockPerson {
  user: UserRow;
  /** Name on the screen and on the PIN slip; the personnel number tells people of the same name apart. */
  label: string;
  /** When the PIN was given out, null without one. */
  pinSince: string | null;
}
const nameKey = (s: string) => s.trim().toLowerCase();

/** Everybody who can clock at a tablet, with or without a PIN. */
export async function clockPeople(db: DbClient, org: OrgRow): Promise<ClockPerson[]> {
  const { rows } = await db.query<UserRow & { pin_since: string | null }>(`select u.*, p.set_at as pin_since from zt_users u left join zt_pins p on p.user_id = u.id where u.org_id = $1 and u.active and u.deleted_at is null order by u.name, u.personnel_no`, [org.id]);
  const people = rows.filter((u) => usesClock(u, org)).sort(byName);
  const names = new Map<string, number>();
  for (const u of people) names.set(nameKey(u.name), (names.get(nameKey(u.name)) ?? 0) + 1);
  return people.map(({ pin_since, ...user }) => ({ user, label: names.get(nameKey(user.name))! > 1 ? `${user.name} (${user.personnel_no ? `Nr. ${user.personnel_no}` : 'ohne Nummer'})` : user.name, pinSince: pin_since }));
}
/** The people on the tablet's screen: everybody with a PIN. */
export async function tabletPeople(db: DbClient, org: OrgRow): Promise<ClockPerson[]> {
  return (await clockPeople(db, org)).filter((p) => p.pinSince);
}

/** The names for the screen of this tablet; `here`: planned at its place around today, or booked there lately. */
export async function tabletNames(db: DbClient, t: Pick<Tablet, 'org' | 'location'>): Promise<Array<{ id: string; name: string; here: boolean }>> {
  const people = await tabletPeople(db, t.org);
  const today = toISODate(new Date(), t.org.time_zone);
  const { rows } = t.location
    ? await db.query<{ user_id: string }>(
        `select user_id from zt_shifts where org_id = $1 and location = $2 and date between $3::date - 1 and $3::date + 6 and user_id is not null and deleted_at is null and not removed
         union select user_id from zt_time_entries where org_id = $1 and location = $2 and date between $3::date - 14 and $3::date and deleted_at is null`,
        [t.org.id, t.location, today],
      )
    : { rows: [] };
  const here = new Set(rows.map((r) => r.user_id));
  return people.map((p) => ({ id: p.user.id, name: p.label, here: here.has(p.user.id) }));
}

export async function pinSince(db: DbClient, userId: string): Promise<string | null> {
  return (await db.query<{ set_at: string }>(`select set_at from zt_pins where user_id = $1`, [userId])).rows[0]?.set_at ?? null;
}

/** 4 digits, none of the few that everybody tries first (1111, 1234, 4321). */
export function randomPin(): string {
  for (;;) {
    const pin = String(randomInt(10_000)).padStart(4, '0');
    const steps = new Set([1, 2, 3].map((i) => Number(pin[i]) - Number(pin[i - 1])));
    if (steps.size > 1 || ![0, 1, -1].includes([...steps][0])) return pin;
  }
}

const PIN_NOW = { max: 5, windowMinutes: 5 };
const PIN_DAY = { max: 30, windowMinutes: 24 * 60 };
const pinKeys = (userId: string) => [`pin:now:${userId}`, `pin:day:${userId}`];

/** New PINs for these people; an earlier one ends with it. They are shown once and cannot be read again. */
export async function setPins(db: DbClient, s: Session, actor: AuditActor, userIds: string[]): Promise<Array<{ userId: string; name: string; pin: string }>> {
  return inTx(db, async (c) => {
    const out = [];
    const people = await clockPeople(c, s.org);
    for (const id of [...new Set(userIds)].sort()) {
      const user = await assertCanManage(c, s, id);
      if (!usesClock(user, s.org)) throw new ApiError(400, `${user.name} verwendet keine Stempeluhr${user.active ? ' (Stammdaten: Erfassungsart)' : ', das Konto ist deaktiviert'}.`);
      const label = people.find((p) => p.user.id === id)?.label ?? user.name;
      if (people.some((p) => p.user.id !== id && nameKey(p.label) === nameKey(label))) throw new ApiError(400, `${user.name} gibt es mehrmals. Bitte zuerst Personalnummern eintragen, damit am Tablet jede Person ihren Namen erkennt.`);
      const pin = randomPin();
      await c.query(`insert into zt_pins (user_id, org_id, pin_hash, set_by) values ($1,$2,$3,$4) on conflict (user_id) do update set pin_hash = excluded.pin_hash, set_by = excluded.set_by, set_at = now()`, [id, s.org.id, pinHash(id, pin), s.user.id]);
      await clearEvents(c, pinKeys(id));
      await audit(c, actor, s.org.id, 'pin.set', 'user', id, null, null);
      out.push({ userId: id, name: label, pin });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  });
}

export async function removePin(db: DbClient, s: Session, actor: AuditActor, userId: string): Promise<void> {
  const user = await assertCanManage(db, s, userId);
  const { rows } = await db.query(`delete from zt_pins where user_id = $1 returning user_id`, [user.id]);
  if (rows.length) await audit(db, actor, s.org.id, 'pin.remove', 'user', user.id, null, null);
}

/** Who is standing at the tablet. Wrong PINs are counted before they are compared, so parallel tries share the limit. */
export async function personByPin(db: DbClient, org: OrgRow, userId: string, pin: string): Promise<ClockPerson> {
  const person = (await tabletPeople(db, org)).find((p) => p.user.id === userId);
  if (!person) throw new ApiError(404, 'Für diese Person gibt es keine PIN mehr. Bitte bei der Führungskraft nachfragen.');
  const [now, day] = pinKeys(userId);
  const today = await countEvent(db, day, PIN_DAY);
  if (today) throw new ApiError(429, 'Zu viele falsche PINs heute. Die Führungskraft kann eine neue PIN vergeben.', { retryAfterSeconds: today });
  const wait = await countEvent(db, now, PIN_NOW);
  if (wait) {
    await uncountEvent(db, [day]);
    throw tooMany('Zu viele falsche PINs.', wait);
  }
  const { rows } = await db.query<{ pin_hash: string }>(`select pin_hash from zt_pins where user_id = $1`, [userId]);
  if (!rows[0] || !safeEqual(rows[0].pin_hash, pinHash(userId, pin))) throw new ApiError(403, 'Die PIN stimmt nicht.', { code: 'wrong_pin' });
  await uncountEvent(db, [day]);
  await clearEvents(db, [now]);
  return person;
}

export interface TabletView {
  name: string;
  /** Null: not chosen yet, the tablet goes on in the language of its start screen. */
  lang: Lang | null;
  clock: ServerClock;
  projects: Array<{ id: string; code: string; name: string }>;
  /** What the person booked on lately, the latest first. */
  recent: string[];
  /** Whether a job that is not in the list may be entered here. */
  mayAdd: boolean;
  /** That of the shift at hand, chosen beforehand. */
  project: string | null;
  /** The rest after the last work, where the next start would be too early. */
  restUntil: string | null;
  /** Own bookings of the last seven days, newest day first. */
  days: Array<{ date: string; entries: Array<{ startAt: string | null; endAt: string | null; breakMinutes: number; minutes: number }> }>;
  /** `place`: where it is another one than that of the tablet. */
  shifts: Array<{ date: string; start: string; end: string; place: EntryLocation | null }>;
  /** Somebody has decided about a request for days off lately; which one is on the page for it. */
  leaveDecided: boolean;
  /** The same for a time that was reported as wrong. */
  timesDecided: boolean;
  /** Unread ones, newest first. They are meant for a group, so others nearby may see them. */
  notices: Array<Pick<Notice, 'id' | 'title' | 'body' | 'from' | 'createdAt'>>;
}
/** What a person sees after the PIN: the own clock, bookings and shifts. No balance and no absences, others stand nearby; days off are a page of their own, see tablet-leave.ts. */
export async function tabletView(db: DbClient, { org, location }: Pick<Tablet, 'org' | 'location'>, { user, label }: Pick<ClockPerson, 'user' | 'label'>): Promise<TabletView> {
  const places = orgPlaces(org);
  const hereAt = location ?? (places.list.some((l) => siteName(l) !== null) ? null : places.standard);
  const asOf = new Date().toISOString();
  const today = toISODate(asOf, org.time_zone);
  const [timer, entries, projects] = [await getTimer(db, user.id), await listEntries(db, org.id, user.id, addDays(today, -6), today), await listProjects(db, org.id)];
  const plan = await planForDays(db, org, user.id, today, addDays(today, 7), []);
  const planned = (await shiftNow(db, org, user.id))?.projectId;
  const days = new Map<string, TabletView['days'][number]['entries']>();
  for (const e of entries) {
    const minutes = e.duration_minutes ?? (e.start_at && e.end_at ? minutesBetween(e.start_at, e.end_at) - e.break_minutes : 0);
    days.set(e.date, [...(days.get(e.date) ?? []), { startAt: e.start_at, endAt: e.end_at, breakMinutes: e.break_minutes, minutes }]);
  }
  return {
    name: label,
    lang: user.lang ?? null,
    clock: { ...timerState(timer), note: null, asOf },
    projects: projects.map((p) => ({ id: p.id, code: p.code, name: p.name })),
    recent: await recentProjects(db, user.id),
    mayAdd: staffProjects(org) || (projects.length > 0 && mayAddProject(org, user)),
    project: projects.find((p) => p.id === planned)?.id ?? null,
    restUntil: timer ? null : await restOver(db, org, user, plan, asOf),
    days: [...days].reverse().map(([date, list]) => ({ date, entries: list })),
    shifts: Object.entries(plan).sort().flatMap(([date, list]) => list.filter((p) => !p.absent).map((p) => ({ date, start: p.start, end: p.end, place: p.location === hereAt ? null : p.location }))),
    leaveDecided: await leaveDecided(db, org, user.id, today),
    timesDecided: await timesDecided(db, org, user.id),
    notices: (await noticesFor(db, org, user.id, { unread: true })).map(({ readAt: _read, ...n }) => n),
  };
}
