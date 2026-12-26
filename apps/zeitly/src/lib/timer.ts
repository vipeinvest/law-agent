import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import type { UserRow } from './org';
import { getTimer, insertEntry, type TimerRow } from './repo';
import { assertRangeEditable, withUserLock } from './locks';
import { maxClockMinutes } from './clock';
import { assertProject } from './team';
import { breaksUntil, breakSum, clockedBreak } from '@/domain/breaks';
import { minutesBetween, toISODate } from '@/domain/time';
import type { EntryLocation, EntryType, TimeEntry } from '@/domain/types';

/** Set when a manager ends the clock of somebody else. */
export interface ByManager {
  user: UserRow;
  reason: string;
}

export interface TimerState {
  running: boolean;
  startedAt: string | null;
  onBreak: boolean;
  breakStartedAt: string | null;
  breakMinutes: number;
  type: EntryType;
  location: EntryLocation;
  projectId: string | null;
  note: string | null;
  /** net minutes so far (excluding breaks) */
  elapsedMinutes: number;
}

export function timerState(t: TimerRow | null, now = new Date()): TimerState {
  if (!t) return { running: false, startedAt: null, onBreak: false, breakStartedAt: null, breakMinutes: 0, type: 'work', location: 'office', projectId: null, note: null, elapsedMinutes: 0 };
  const gross = Math.max(0, Math.round((now.getTime() - new Date(t.started_at).getTime()) / 60000));
  const liveBreak = t.break_started_at ? Math.max(0, Math.round((now.getTime() - new Date(t.break_started_at).getTime()) / 60000)) : 0;
  const breaks = t.break_minutes + liveBreak;
  return {
    running: true,
    startedAt: t.started_at,
    onBreak: !!t.break_started_at,
    breakStartedAt: t.break_started_at,
    breakMinutes: breaks,
    type: t.type,
    location: t.location,
    projectId: t.project_id,
    note: t.note,
    elapsedMinutes: Math.max(0, gross - breaks),
  };
}

/** The running clock as a booking that goes until now, with its breaks one by one, the one going on included. */
export function clockSoFar(t: TimerRow | null, now: string): Array<Pick<TimeEntry, 'startAt' | 'endAt' | 'breakMinutes' | 'breaks'>> {
  if (!t || t.type === 'oncall') return [];
  return [{ startAt: new Date(t.started_at).toISOString(), endAt: now, breakMinutes: t.break_minutes, breaks: [...(t.breaks ?? []), ...(t.break_started_at ? [{ start: new Date(t.break_started_at).toISOString(), end: now }] : [])] }];
}

export async function startTimer(db: DbClient, s: Session, actor: AuditActor, opts: { type: EntryType; location: EntryLocation; projectId: string | null; note: string | null; at?: string }): Promise<TimerState> {
  const startedAt = clampAt(opts.at);
  const day = toISODate(startedAt, s.org.time_zone);
  return withUserLock(db, s.user.id, async (c) => {
    if (await getTimer(c, s.user.id)) throw new ApiError(409, 'Es läuft bereits eine Zeiterfassung.');
    await assertRangeEditable(c, s, s.user.id, day, day);
    await assertProject(c, s.org.id, opts.projectId);
    await c.query(`insert into zt_timers (user_id, org_id, started_at, type, location, project_id, note) values ($1,$2,$3,$4,$5,$6,$7)`, [s.user.id, s.org.id, startedAt, opts.type, opts.location, opts.projectId, opts.note]);
    await audit(c, actor, s.org.id, 'timer.start', 'timer', s.user.id, null, { startedAt, ...opts });
    return timerState(await getTimer(c, s.user.id));
  });
}

export async function updateTimer(db: DbClient, s: Session, actor: AuditActor, patch: { location?: EntryLocation; projectId?: string | null; note?: string | null; type?: EntryType }): Promise<TimerState> {
  return withUserLock(db, s.user.id, async (c) => {
    const t = await getTimer(c, s.user.id);
    if (!t) throw new ApiError(409, 'Keine laufende Zeiterfassung.');
    await assertProject(c, s.org.id, patch.projectId);
    await c.query(
      `update zt_timers set location = coalesce($2, location), project_id = case when $3::boolean then $4::uuid else project_id end, note = case when $5::boolean then $6 else note end, type = coalesce($7, type), updated_at = now() where user_id = $1`,
      [s.user.id, patch.location ?? null, patch.projectId !== undefined, patch.projectId ?? null, patch.note !== undefined, patch.note ?? null, patch.type ?? null],
    );
    await audit(c, actor, s.org.id, 'timer.update', 'timer', s.user.id, t, patch);
    return timerState(await getTimer(c, s.user.id));
  });
}

export async function breakTimer(db: DbClient, s: Session, actor: AuditActor, action: 'start' | 'end', at?: string): Promise<TimerState> {
  return withUserLock(db, s.user.id, async (c) => {
    const t = await getTimer(c, s.user.id);
    if (!t) throw new ApiError(409, 'Keine laufende Zeiterfassung.');
    const now = clampAt(at);
    if (action === 'start') {
      if (t.break_started_at) throw new ApiError(409, 'Pause läuft bereits.');
      // two devices with different clocks: a break begins neither before the work nor during the one before
      const start = [now, new Date(t.started_at).toISOString(), t.breaks.at(-1)?.end ?? ''].sort().at(-1);
      await c.query(`update zt_timers set break_started_at = $2, updated_at = now() where user_id = $1`, [s.user.id, start]);
    } else {
      if (!t.break_started_at) throw new ApiError(409, 'Keine Pause aktiv.');
      const taken = clockedBreak(t.break_started_at, now);
      const add = Math.max(0, breakSum([taken]));
      await c.query(`update zt_timers set break_started_at = null, break_minutes = break_minutes + $2, breaks = breaks || $3::jsonb, updated_at = now() where user_id = $1`, [s.user.id, add, JSON.stringify(add ? [taken] : [])]);
    }
    await audit(c, actor, s.org.id, `timer.break_${action}`, 'timer', s.user.id, null, { at: now });
    return timerState(await getTimer(c, s.user.id));
  });
}

/**
 * Stop → one time entry on the day the clock was started, also over midnight. One clock is booked once, however often it
 * is stopped. A clock that ran too long is not booked and keeps running until the person names the end (`endedAt`, which
 * may lie days back). `notClocked`: minutes of a break taken without the clock.
 */
export async function stopTimer(db: DbClient, s: Session, actor: AuditActor, at?: string, finalNote?: string | null, endedAt?: string, by?: ByManager, notClocked = 0): Promise<{ entryIds: string[] }> {
  const userId = by?.user.id ?? s.user.id;
  return withUserLock(db, userId, async (c) => {
    const t = await getTimer(c, userId);
    if (!t) throw new ApiError(409, 'Keine laufende Zeiterfassung.');
    const endAt = endedAt ? new Date(Math.min(Date.now(), new Date(endedAt).getTime())).toISOString() : clampAt(at);
    if (endAt <= t.started_at) throw new ApiError(400, 'Ende liegt vor dem Beginn.');
    const date = toISODate(t.started_at, s.org.time_zone);
    await assertRangeEditable(c, s, userId, date, date);
    if (minutesBetween(t.started_at, endAt) > maxClockMinutes(t.type)) {
      throw new ApiError(409, `Die Uhr läuft schon länger als ${maxClockMinutes(t.type) / 60} Stunden. ${by ? 'Bitte prüfe die Uhrzeit.' : 'Bitte gib an, wann du aufgehört hast.'}`, { code: 'clock_too_long' });
    }
    const taken = t.break_started_at ? [...t.breaks, clockedBreak(t.break_started_at, endAt)] : t.breaks;
    // a clock from before the times were kept has minutes only
    const timed = breakSum(t.breaks) === t.break_minutes ? breaksUntil(taken, endAt) : null;
    const clocked = timed ? breakSum(timed) : t.break_minutes + (t.break_started_at ? Math.max(0, minutesBetween(t.break_started_at, endAt)) : 0);
    const gross = breakSum([clockedBreak(t.started_at, endAt)]);
    if (notClocked && clocked + notClocked >= gross) throw new ApiError(400, 'Die Pause ist so lang wie die ganze Zeit. Bitte prüfen.');
    const breakMinutes = Math.min(clocked + notClocked, gross);
    const breaks = notClocked ? null : timed;
    const own = finalNote !== undefined ? finalNote : t.note;
    // the person sees in the booking who entered the end
    const entered = by && `Ende eingetragen von ${s.user.name}: ${by.reason}`;
    const note = entered ? [own?.slice(0, Math.max(0, 497 - entered.length)), entered].filter(Boolean).join(' · ') : own;
    const row = await insertEntry(c, s.org.id, userId, s.user.id, { type: t.type, location: t.location, projectId: t.project_id, note, source: by ? 'correction' : 'timer', durationMinutes: null, date, startAt: t.started_at, endAt, breakMinutes, breaks });
    await c.query(`delete from zt_timers where user_id = $1`, [userId]);
    await audit(c, actor, s.org.id, 'timer.stop', 'timer', userId, t, { endAt, entryIds: [row.id], reason: by?.reason, ...(notClocked && { breakNotClocked: notClocked }) });
    return { entryIds: [row.id] };
  });
}

export async function discardTimer(db: DbClient, s: Session, actor: AuditActor, by?: ByManager): Promise<void> {
  const userId = by?.user.id ?? s.user.id;
  await withUserLock(db, userId, async (c) => {
    const t = await getTimer(c, userId);
    if (!t) return;
    await c.query(`delete from zt_timers where user_id = $1`, [userId]);
    await audit(c, actor, s.org.id, 'timer.discard', 'timer', userId, t, by ? { reason: by.reason } : null);
  });
}

/** Accept a client timestamp for offline replays, but never in the future and max 36 h in the past. */
export function clampAt(at?: string): string {
  const now = Date.now();
  if (!at) return new Date(now).toISOString();
  const t = new Date(at).getTime();
  if (Number.isNaN(t)) return new Date(now).toISOString();
  const min = now - 36 * 3600_000;
  return new Date(Math.min(now, Math.max(min, t))).toISOString();
}
