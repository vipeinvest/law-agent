/** What the device knows about the running clock: last server state plus the actions that still wait for transfer. Pure functions. */
import type { TimerState } from './timer';
import type { EntryLocation, EntryType } from '@/domain/types';

export interface ServerClock extends TimerState {
  /** server time of this state */
  asOf: string;
}

export interface TimerAction {
  action: 'start' | 'stop' | 'break_start' | 'break_end' | 'update';
  at?: string;
  type?: EntryType;
  location?: EntryLocation;
  projectId?: string | null;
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

export function toClock(s: ServerClock): Clock {
  const live = s.breakStartedAt ? minutes(s.breakStartedAt, s.asOf) : 0;
  return { running: s.running, startedAt: s.startedAt, breakStartedAt: s.breakStartedAt, breakMinutes: Math.max(0, s.breakMinutes - live), type: s.type, location: s.location, projectId: s.projectId, note: s.note };
}

export function applyAction(c: Clock, a: TimerAction): Clock {
  const at = a.at ?? new Date().toISOString();
  if (a.action === 'start') return c.running ? c : { ...IDLE, running: true, startedAt: at, type: a.type ?? 'work', location: a.location ?? 'office', projectId: a.projectId ?? null, note: a.note ?? null };
  if (!c.running) return c;
  switch (a.action) {
    case 'stop':
      return { ...IDLE, type: c.type, location: c.location };
    case 'break_start':
      return c.breakStartedAt ? c : { ...c, breakStartedAt: at };
    case 'break_end':
      return c.breakStartedAt ? { ...c, breakStartedAt: null, breakMinutes: c.breakMinutes + minutes(c.breakStartedAt, at) } : c;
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
