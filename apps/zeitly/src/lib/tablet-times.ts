import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { clockTime, isoDate } from '@/domain/fields';
import type { EntryLocation } from '@/domain/types';
import { addDays, minutesBetween, toISODate, toLocalTime } from '@/domain/time';
import { isLang, LANGS, type Lang } from '@/i18n/core';
import { loadT } from '@/i18n/load';
import { ApiError } from './api';
import type { AuditActor } from './audit';
import type { Session } from './auth';
import { maxClockMinutes } from './clock';
import { announceCorrection } from './correction-mail';
import { correctionText, getCorrection, listCorrections, type CorrectionRow } from './correction-store';
import { requestCorrection, withdrawCorrection, type CorrectionPayload } from './corrections';
import { toInstants } from './entries';
import { claimOnce, Repeated } from './once';
import type { OrgRow, UserRow } from './org';
import { startPlace } from './places';
import { getEntry, getTimer, listEntries, listProjects } from './repo';
import { REASON_KEYS, REASONS } from './tablet-reasons';
import { trialOf, trialOver } from './trial';

/** So far back a time can be reported at the tablet: the last month until it is approved. */
const BACK_DAYS = 45;
/** How long a decision is pointed out and stays in the list. */
const DECIDED_DAYS = 14;

const reason = { /** Stays the same when it is sent again. */ clientId: z.string().uuid(), reason: z.enum(REASON_KEYS), /** In own words, for "other". */ text: z.string().trim().max(300).optional() };
const times = { start: clockTime, end: clockTime, breakMinutes: z.number().int().min(0).max(600) };
export const timesActSchema = z.union([
  z.object({ add: z.object({ date: isoDate, ...times, ...reason }) }),
  z.object({ change: z.object({ id: z.string().uuid(), ...times, ...reason }) }),
  z.object({ remove: z.object({ id: z.string().uuid(), ...reason }) }),
  z.object({ withdraw: z.string().uuid() }),
]);
export type TimesAct = z.infer<typeof timesActSchema>;
export const langSchema = z.enum(LANGS);

export interface TimesView {
  today: string;
  /** The earliest day that can be reported. */
  first: string;
  entries: Array<{ id: string; date: string; start: string | null; end: string | null; breakMinutes: number; minutes: number; /** Waits for a decision already. */ asked: boolean }>;
  /** What this person asked for: open ones and those decided lately, newest first. */
  items: Array<{ id: string; text: string; status: CorrectionRow['status']; answer: string | null }>;
}

const isTime = (c: CorrectionRow) => c.action.startsWith('entry');

/** Whether somebody has decided lately about a time this person reported. */
export async function timesDecided(db: DbClient, org: OrgRow, userId: string): Promise<boolean> {
  const { rows } = await db.query(`select 1 from zt_corrections where org_id = $1 and user_id = $2 and requested_by = $2 and action like 'entry%' and status in ('applied','rejected') and decided_by is distinct from $2 and decided_at > now() - ($3 || ' days')::interval limit 1`, [org.id, userId, String(DECIDED_DAYS)]);
  return rows.length > 0;
}

/** `lang`: what the tablet speaks right now; somebody without a language of their own chose it on the start screen. */
export async function timesView(db: DbClient, org: OrgRow, user: UserRow, lang?: Lang): Promise<TimesView> {
  const tz = org.time_zone;
  const today = toISODate(new Date(), tz);
  const first = addDays(today, -BACK_DAYS);
  const t = await loadT(lang ?? (isLang(user.lang) ? user.lang : 'de'));
  const projects = await listProjects(db, org.id);
  const asked = (await listCorrections(db, org.id, [user.id])).filter(isTime);
  const open = new Set(asked.filter((c) => c.status === 'open').map((c) => c.target_id));
  const since = Date.now() - DECIDED_DAYS * 86_400_000;
  return {
    today,
    first,
    entries: (await listEntries(db, org.id, user.id, first, today)).map((e) => ({
      id: e.id,
      date: e.date,
      start: e.start_at && toLocalTime(e.start_at, tz),
      end: e.end_at && toLocalTime(e.end_at, tz),
      breakMinutes: e.break_minutes,
      minutes: e.duration_minutes ?? (e.start_at && e.end_at ? minutesBetween(e.start_at, e.end_at) - e.break_minutes : 0),
      asked: open.has(e.id),
    })),
    // what a manager asked for about this person is between the two who decide
    items: asked.filter((c) => c.requested_by === user.id).filter((c) => c.status === 'open' || (c.status !== 'withdrawn' && new Date(c.decided_at!).getTime() > since)).map((c) => ({ id: c.id, text: correctionText(c, projects, t), status: c.status, answer: c.status === 'rejected' ? c.decision_note : null })),
  };
}

/** What cannot be right is said at once, the rest is for whoever decides. */
async function assertPlausible(db: DbClient, s: Session, p: { date: string; start: string; end: string; breakMinutes: number; type: Parameters<typeof maxClockMinutes>[0] }, except?: string): Promise<void> {
  const at = toInstants(p, s.org.time_zone);
  const [startAt, endAt] = [at.startAt!, at.endAt!];
  if (new Date(endAt).getTime() > Date.now()) throw new ApiError(400, 'Diese Zeit ist noch nicht vorbei.');
  const minutes = minutesBetween(startAt, endAt);
  if (minutes > maxClockMinutes(p.type)) throw new ApiError(400, 'Das wäre sehr lang. Bitte Beginn und Ende prüfen.');
  if (p.breakMinutes >= minutes) throw new ApiError(400, 'Die Pause ist so lang wie die ganze Zeit. Bitte prüfen.');
  const timer = await getTimer(db, s.user.id);
  if (timer && new Date(timer.started_at).getTime() < new Date(endAt).getTime()) throw new ApiError(409, 'Zu dieser Zeit läuft deine Uhr. Bitte zuerst ausstempeln.');
  const near = await listEntries(db, s.org.id, s.user.id, addDays(p.date, -1), addDays(p.date, 1));
  // a clock keeps the seconds: a booking until 12:00:40 and one from 12:00 follow each other
  const shared = (from: string, to: string) => Math.min(new Date(to).getTime(), new Date(endAt).getTime()) - Math.max(new Date(from).getTime(), new Date(startAt).getTime());
  if (near.some((e) => e.id !== except && e.start_at && e.end_at && shared(e.start_at, e.end_at) >= 60_000)) throw new ApiError(409, 'In dieser Zeit ist schon etwas gebucht. Bitte die Uhrzeit prüfen oder jene Buchung ändern.');
}

/** At the tablet 404 and 429 are about the PIN and end the page; everything else is said on it. */
const stay = (e: unknown) => (e instanceof ApiError && [404, 429].includes(e.status) ? new ApiError(409, e.message) : e);

/**
 * Asks for a changed, missing or superfluous booking. Whoever leads the person decides, also while the month is open:
 * at a shared device with four digits nobody changes their own times.
 */
export async function timesAct(db: Db, s: Session, actor: AuditActor, act: TimesAct, place: EntryLocation | null): Promise<void> {
  if (trialOf(s.org)?.over) throw trialOver();
  if ('withdraw' in act) {
    const row = await getCorrection(db, s.org.id, act.withdraw);
    if (!row || row.user_id !== s.user.id || row.requested_by !== s.user.id || !isTime(row)) throw new ApiError(409, 'Antrag nicht gefunden.');
    if (row.status === 'withdrawn') return; // the same tap a moment earlier
    return withdrawCorrection(db, s, actor, row.id).catch((e) => {
      throw stay(e);
    });
  }
  const what = 'add' in act ? act.add : 'change' in act ? act.change : act.remove;
  if (what.reason === 'other' && !what.text) throw new ApiError(400, 'Bitte schreib kurz dazu, was nicht stimmt.');
  const why = what.reason === 'other' ? what.text! : REASONS[what.reason];
  // sent again, it must not run into the request it made itself
  const { rows: known } = await db.query(`select 1 from zt_client_actions where user_id = $1 and client_id = $2`, [s.user.id, what.clientId]);
  if (known.length) return;
  const today = toISODate(new Date(), s.org.time_zone);
  const entry = 'id' in what ? await getEntry(db, s.org.id, what.id) : null;
  if ('id' in what && entry?.user_id !== s.user.id) throw new ApiError(409, 'Buchung nicht gefunden.');
  const date = entry ? entry.date : 'add' in act ? act.add.date : today;
  if (date > today) throw new ApiError(400, 'Diese Zeit ist noch nicht vorbei.');
  if (date < addDays(today, -BACK_DAYS)) throw new ApiError(400, 'So weit zurück geht es hier nicht. Bitte sprich mit deiner Führungskraft.');
  let payload: CorrectionPayload;
  if ('remove' in act) payload = { action: 'entry_delete', targetId: act.remove.id, reason: why };
  else {
    const p = 'add' in act ? act.add : act.change;
    const type = entry?.type ?? 'work';
    await assertPlausible(db, s, { date, start: p.start, end: p.end, breakMinutes: p.breakMinutes, type }, entry?.id);
    const change = { date, start: p.start, end: p.end, breakMinutes: p.breakMinutes, type, location: entry?.location ?? startPlace(s.org, place), projectId: entry?.project_id ?? null, note: entry?.note ?? null };
    payload = entry ? { action: 'entry_update', targetId: entry.id, entry: change, reason: why } : { action: 'entry_create', entry: change, reason: why };
  }
  try {
    const row = await requestCorrection(db, s, actor, payload, { openMonth: true, first: (c) => claimOnce(c, s, what.clientId) });
    await announceCorrection(db, s, row);
  } catch (e) {
    if (e instanceof Repeated) return;
    throw stay(e);
  }
}
