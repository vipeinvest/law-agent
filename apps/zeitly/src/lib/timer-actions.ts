import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { ApiError } from './api';
import type { AuditActor } from './audit';
import type { Session } from './auth';
import { placeSchema } from '@/domain/places';
import { ENTRY_TYPES } from '@/domain/types';
import { breaksFrom, breakSum } from '@/domain/breaks';
import { breaksLater, MAX_ACTION_AGE_HOURS, switchMoment } from './clock';
import { withUserLock } from './locks';
import { placeFor, startPlace } from './places';
import { getTimer } from './repo';
import type { OrgRow } from './org';
import { trialOver } from './trial';
import { breakTimer, clampAt, discardTimer, startTimer, stopTimer, timerState, updateTimer, type TimerState } from './timer';

export const timerActionSchema = z.object({
  action: z.enum(['start', 'stop', 'break_start', 'break_end', 'update', 'switch', 'discard']),
  at: z.string().datetime().optional(),
  type: z.enum(ENTRY_TYPES).optional(),
  location: placeSchema.optional(),
  projectId: z.string().uuid().nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  /** Stop: the end the person gave for a clock that was forgotten; may lie further back than `at`. */
  endedAt: z.string().datetime().optional(),
  /** Stop: minutes of a break that was taken but not clocked, on top of those that were. */
  breakMinutes: z.number().int().min(0).max(600).optional(),
  /** Start of the clock that the device showed; stop, break, change and discard never touch another clock. */
  startedAt: z.string().datetime().optional(),
  /** Id given by the device: the same id counts once, so sending again is harmless. */
  clientId: z.string().uuid().optional(),
  /** Person who tapped; an action is never booked for anybody else. */
  userId: z.string().uuid().optional(),
});
export type TimerActionBody = z.infer<typeof timerActionSchema>;

export interface TimerActionResult extends TimerState {
  /** server time of this state – the device keeps the newest one */
  asOf: string;
  repeated?: true;
  stopped?: { entryIds: string[] };
}

/** After the trial no new clock starts; one that was started before its end, for example offline, still counts. */
export function assertStartAllowed(org: OrgRow, b: Pick<TimerActionBody, 'action' | 'at'>): void {
  if ((b.action === 'start' || b.action === 'switch') && org.trial_ends_at && clampAt(b.at) >= new Date(org.trial_ends_at).toISOString()) throw trialOver();
}

export async function runTimerAction(db: Db, s: Session, actor: AuditActor, b: TimerActionBody): Promise<TimerActionResult> {
  if (b.userId && b.userId !== s.user.id) throw new ApiError(403, 'Diese Stempelung gehört zu einem anderen Konto.', { code: 'other_user' });
  // the lock for the person comes first, as everywhere else: two actions at the same time never wait for each other
  return withUserLock(db, s.user.id, async (c) => {
    if (b.clientId) {
      // The id is taken in the same transaction as the booking: a refused action frees it again, a parallel repeat waits for the first one.
      const { rows } = await c.query(`insert into zt_client_actions (user_id, client_id, org_id) values ($1,$2,$3) on conflict do nothing returning client_id`, [s.user.id, b.clientId, s.org.id]);
      if (!rows.length) return { ...timerState(await getTimer(c, s.user.id)), asOf: new Date().toISOString(), repeated: true as const };
      if (b.at && Date.now() - new Date(b.at).getTime() > MAX_ACTION_AGE_HOURS * 3600_000) throw new ApiError(409, `Älter als ${MAX_ACTION_AGE_HOURS} Stunden. Bitte trag die Zeit von Hand nach.`);
    }
    if (b.startedAt && b.action !== 'start') await assertSameClock(c, s, b.startedAt);
    const state = await apply(c, s, actor, b);
    return { ...state, asOf: new Date().toISOString() };
  });
}

async function assertSameClock(db: DbClient, s: Session, startedAt: string): Promise<void> {
  const { rows } = await db.query<{ started_at: string }>(`select started_at from zt_timers where user_id = $1`, [s.user.id]);
  if (rows.length && new Date(rows[0].started_at).getTime() !== new Date(startedAt).getTime()) throw new ApiError(409, 'Gehört zu einer Uhr, die nicht mehr läuft. Inzwischen läuft eine andere.');
}

async function apply(db: DbClient, s: Session, actor: AuditActor, b: TimerActionBody): Promise<TimerState & { stopped?: { entryIds: string[] } }> {
  switch (b.action) {
    case 'start':
      return startTimer(db, s, actor, { type: b.type ?? 'work', location: startPlace(s.org, b.location), projectId: b.projectId ?? null, note: b.note ?? null, at: b.at });
    case 'stop': {
      const stopped = await stopTimer(db, s, actor, b.at, b.note, b.endedAt, undefined, b.breakMinutes);
      return { ...timerState(null), stopped };
    }
    case 'break_start':
      return breakTimer(db, s, actor, 'start', b.at);
    case 'break_end':
      return breakTimer(db, s, actor, 'end', b.at);
    case 'update':
      return updateTimer(db, s, actor, { location: b.location && placeFor(s.org, b.location, (await getTimer(db, s.user.id))?.location), projectId: b.projectId, note: b.note, type: b.type });
    case 'switch': {
      const t = await getTimer(db, s.user.id);
      if (!t) throw new ApiError(409, 'Keine laufende Zeiterfassung.');
      const next = { type: b.type ?? t.type, location: b.location ? placeFor(s.org, b.location, t.location) : t.location, projectId: b.projectId === undefined ? t.project_id : b.projectId };
      const startedAt = new Date(t.started_at).toISOString();
      if (new Date(clampAt(b.at)).getTime() < new Date(startedAt).getTime() - 60_000) throw new ApiError(409, 'Die Uhrzeit auf diesem Gerät geht nach. Bitte stell sie richtig und versuch es noch einmal.');
      const at = switchMoment(startedAt, clampAt(b.at));
      if (!at) return updateTimer(db, s, actor, { ...next, note: b.note });
      // a change that arrives late: breaks clocked after it on another device belong to the new clock; one that was going on ends with the change
      const later = breakSum(t.breaks) === t.break_minutes ? breaksFrom(t.breaks, at) : [];
      const onBreak = t.break_started_at && breaksLater(t.break_started_at, at) ? t.break_started_at : null;
      const stopped = await stopTimer(db, s, actor, at);
      await startTimer(db, s, actor, { ...next, note: b.note ?? null, at });
      if (later.length || onBreak) await db.query(`update zt_timers set breaks = $2::jsonb, break_minutes = $3, break_started_at = $4 where user_id = $1`, [s.user.id, JSON.stringify(later), breakSum(later), onBreak]);
      return { ...timerState(await getTimer(db, s.user.id)), stopped };
    }
    case 'discard':
      await discardTimer(db, s, actor);
      return timerState(null);
  }
}
