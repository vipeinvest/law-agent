/** What the device knows about the running clock: last server state plus the actions that still wait for transfer. Pure functions. */
import type { TimerState } from './timer';
import { addDays, localDateTimeToInstant, toISODate } from '@/domain/time';
import type { EntryLocation, EntryType } from '@/domain/types';

/** Actions that waited on the device are booked at their own time for this long; older ones have to be entered by hand. */
export const MAX_ACTION_AGE_HOURS = 36;

/** A clock that ran longer was most likely forgotten: it is not booked, the person names the end. On-call time may take a whole day. */
export const maxClockMinutes = (type: EntryType) => (type === 'oncall' ? 24 : 16) * 60;

/** From here on the person is asked after the stop whether they left earlier: a day this long is rare, a late tap is not. */
export const LONG_CLOCK_MINUTES = 11 * 60;

/** Minutes of a break typed for a clock without one; null when it is no usable number. */
export function typedBreak(text: string): number | null {
  const s = text.trim();
  return !s ? 0 : /^\d{1,3}$/.test(s) && Number(s) <= 600 ? Number(s) : null;
}

/** The moment a clock ended, from the time on the wall: that day, or the next one when it lies before the start. */
export function clockEnd(startedAt: string, time: string, timeZone: string): string {
  const day = toISODate(startedAt, timeZone);
  const sameDay = localDateTimeToInstant(day, time, timeZone);
  return sameDay > startedAt ? sameDay : localDateTimeToInstant(addDays(day, 1), time, timeZone);
}

export interface PlannedStop {
  end: string;
  breakMinutes: number;
}
/**
 * How the shift would have ended for which a clock was started: a suggestion when nobody stopped it. `booked`: what the
 * person has booked that day and the day before, so that a break already taken is not suggested once more.
 */
export function plannedStop(shifts: Array<{ date: string; start: string; end: string; breakMinutes: number }>, startedAt: string, timeZone: string, booked: Array<{ startAt: string | null; endAt: string | null; breakMinutes: number }> = [], now = Date.now()): PlannedStop | null {
  const ms = (iso: string) => new Date(iso).getTime();
  const started = ms(startedAt);
  const before = booked
    .flatMap((b) => (b.startAt && b.endAt && ms(b.endAt) < started + 60_000 ? [{ from: ms(b.startAt), to: ms(b.endAt), breakMinutes: b.breakMinutes }] : []))
    .sort((a, b) => a.from - b.from);
  // after a change of project the clock is younger than the work
  const begin = before.reduceRight((at, b) => (Math.abs(at - b.to) < 60_000 ? b.from : at), started);
  const day = toISODate(new Date(begin).toISOString(), timeZone);
  const near = shifts
    .filter((x) => x.date === day)
    .map((x) => ({ x, start: localDateTimeToInstant(day, x.start, timeZone) }))
    .map(({ x, start }) => ({ x, from: ms(start), to: ms(clockEnd(start, x.end, timeZone)) }))
    // the end has to be one that can be booked for this clock
    .filter(({ x, to }) => to > started && to <= now && to - started <= maxClockMinutes('work') * 60_000 && ms(clockEnd(startedAt, x.end, timeZone)) === to)
    .sort((a, b) => Math.abs(a.from - begin) - Math.abs(b.from - begin))[0];
  if (!near) return null;
  const inShift = before.filter((b) => b.to > near.from);
  const pauses = inShift.map((b, i) => b.breakMinutes * 60_000 + Math.max(0, (inShift[i + 1]?.from ?? started) - b.to));
  const taken = Math.round(pauses.reduce((sum, p) => sum + p, 0) / 60_000);
  return { end: near.x.end, breakMinutes: Math.max(0, near.x.breakMinutes - taken) };
}

/** Changes this soon after the start are meant for the whole clock: somebody taps Start first and picks the project then. */
export const SETTLING_MINUTES = 5;

/** The moment a clock is split, on a full minute so that no part of it gets lost; null when nothing was worked before. */
export function switchMoment(startedAt: string, at: string): string | null {
  const moment = new Date(Math.floor(new Date(at).getTime() / 60_000) * 60_000).toISOString();
  return new Date(moment).getTime() - new Date(startedAt).getTime() >= 60_000 ? moment : null;
}

/** Whether a break began after the minute in which the clock was split; one that was going on ends with the change. */
export const breaksLater = (breakStartedAt: string, split: string) => new Date(breakStartedAt).getTime() - new Date(split).getTime() >= 60_000;

export interface ServerClock extends TimerState {
  /** server time of this state */
  asOf: string;
}

export interface TimerAction {
  /** switch: books the time so far and goes on with other details at once */
  action: 'start' | 'stop' | 'break_start' | 'break_end' | 'update' | 'switch' | 'discard';
  at?: string;
  /** end that the person gave for a forgotten clock (only for stop); `at` stays the moment of the tap */
  endedAt?: string;
  /** minutes of a break that was taken but not clocked (only for stop) */
  breakMinutes?: number;
  /** start of the clock on the screen when the button was tapped (not for start) */
  startedAt?: string;
  type?: EntryType;
  location?: EntryLocation;
  projectId?: string | null;
  /** for a switch the note of what comes now; the hours before keep theirs */
  note?: string | null;
}

export interface Clock {
  running: boolean;
  startedAt: string | null;
  breakStartedAt: string | null;
  /** finished breaks only – the running one is counted live */
  breakMinutes: number;
  type: EntryType;
  location: EntryLocation;
  projectId: string | null;
  note: string | null;
}

export const IDLE: Clock = { running: false, startedAt: null, breakStartedAt: null, breakMinutes: 0, type: 'work', location: 'office', projectId: null, note: null };

const minutes = (from: string, to: string) => Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60000));

export const sameInstant = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();

export function toClock(s: ServerClock): Clock {
  const live = s.breakStartedAt ? minutes(s.breakStartedAt, s.asOf) : 0;
  return { running: s.running, startedAt: s.startedAt, breakStartedAt: s.breakStartedAt, breakMinutes: Math.max(0, s.breakMinutes - live), type: s.type, location: s.location, projectId: s.projectId, note: s.note };
}

export function applyAction(c: Clock, a: TimerAction): Clock {
  const at = a.at ?? new Date().toISOString();
  if (a.action === 'start') return c.running ? c : { ...IDLE, running: true, startedAt: at, type: a.type ?? 'work', location: a.location ?? 'office', projectId: a.projectId ?? null, note: a.note ?? null };
  if (!c.running || (a.startedAt && !sameInstant(a.startedAt, c.startedAt))) return c; // tapped for another clock
  switch (a.action) {
    case 'stop':
    case 'discard':
      return { ...IDLE, type: c.type, location: c.location };
    case 'break_start':
      return c.breakStartedAt ? c : { ...c, breakStartedAt: at };
    case 'break_end':
      return c.breakStartedAt ? { ...c, breakStartedAt: null, breakMinutes: c.breakMinutes + minutes(c.breakStartedAt, at) } : c;
    case 'switch': {
      const from = switchMoment(c.startedAt!, at);
      // a break that began on another device after the change goes on
      const onBreak = from && c.breakStartedAt && breaksLater(c.breakStartedAt, from) ? c.breakStartedAt : null;
      return { ...c, type: a.type ?? c.type, location: a.location ?? c.location, projectId: a.projectId === undefined ? c.projectId : a.projectId, ...(from ? { startedAt: from, breakStartedAt: onBreak, breakMinutes: 0, note: a.note ?? null } : { note: a.note === undefined ? c.note : a.note }) };
    }
    case 'update':
      return { ...c, type: a.type ?? c.type, location: a.location ?? c.location, projectId: a.projectId === undefined ? c.projectId : a.projectId, note: a.note === undefined ? c.note : a.note };
  }
}

export function replay(c: Clock, actions: TimerAction[]): Clock {
  return actions.reduce(applyAction, c);
}

/** Seconds to display at a given moment. */
export function clockSeconds(c: Clock, now: number): { worked: number; currentBreak: number; breaks: number } {
  const since = (iso: string | null) => (iso ? Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000)) : 0);
  if (!c.running) return { worked: 0, currentBreak: 0, breaks: 0 };
  const currentBreak = since(c.breakStartedAt);
  const breaks = c.breakMinutes * 60 + currentBreak;
  return { worked: Math.max(0, since(c.startedAt) - breaks), currentBreak, breaks };
}
