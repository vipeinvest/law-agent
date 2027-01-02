import 'server-only';
import { addDays, minutesBetween, toISODate } from '@/domain/time';
import type { EntryLocation, TimeEntry } from '@/domain/types';
import type { OrgRow, UserRow } from './org';
import { toEntry, type AbsenceRow, type EntryRow, type TimerRow } from './repo';
import type { ShiftRow } from './repo-v2';
import { isBooked, shiftTimes } from './roster';

/** What somebody has worked and what the plan still has for them. Only functions in here: the roster uses them and is used by them. */
export interface WorkSources {
  shifts: ShiftRow[];
  entries: EntryRow[];
  absences: AbsenceRow[];
  timers: TimerRow[];
}

const iso = (t: string) => new Date(t).toISOString();
export const planEntry = (x: ShiftRow, userId: string, tz: string): TimeEntry => ({ id: `plan-${x.id}`, userId, date: x.date, ...shiftTimes(x, tz), breakMinutes: x.break_minutes, durationMinutes: null, type: 'work', location: x.location, projectId: x.project_id, note: null, source: 'plan', status: 'open' });
export const offOn = (absences: AbsenceRow[], userId: string, date: string) => absences.find((a) => a.user_id === userId && a.date_from <= date && a.date_to >= date && a.status === 'approved' && !a.half_day);

/** What the person has worked and will work in these weeks: bookings, and the plan where nothing is booked yet. */
export function workOf(org: OrgRow, u: UserRow, at: WorkSources): TimeEntry[] {
  const tz = org.time_zone;
  const entries = at.entries.filter((e) => e.user_id === u.id);
  const times = entries.map((e: EntryRow) => ({ date: e.date, type: e.type, startAt: e.start_at, endAt: e.end_at }));
  const shifts = at.shifts.filter((x) => x.user_id === u.id);
  const now = new Date().toISOString();
  const plan = shifts
    .filter((x) => !x.adopted_entry_id && !offOn(at.absences, u.id, x.date))
    .flatMap((x) => {
      const p = planEntry(x, u.id, tz);
      const sameDay = entries.filter((e) => e.date === x.date && e.type === 'work');
      if (p.endAt! <= now || sameDay.some((e) => !e.start_at)) return isBooked(x, shifts, times, tz) ? [] : [p];
      // still to come or running: what is booked already does not replace the hours after it
      const booked = sameDay.filter((e) => iso(e.start_at!) < p.endAt! && iso(e.end_at!) > p.startAt!).map((e) => iso(e.end_at!));
      const rest = [p.startAt!, ...booked].sort().at(-1)!;
      return rest >= p.endAt! ? [] : [{ ...p, startAt: rest, breakMinutes: booked.length ? 0 : p.breakMinutes }];
    });
  const timer = at.timers.find((t) => t.user_id === u.id);
  const running: TimeEntry[] = [];
  if (timer) {
    // the clock goes on until now, or until the end of the shift it was started for
    const startAt = iso(timer.started_at);
    const soFar = [now, new Date(new Date(startAt).getTime() + 60_000).toISOString()].sort().at(-1)!;
    const own = plan.filter((x) => x.startAt! < soFar && x.endAt! > startAt);
    plan.splice(0, plan.length, ...plan.filter((x) => !own.includes(x)));
    running.push({ id: 'clock', userId: u.id, date: toISODate(timer.started_at, tz), startAt, endAt: [soFar, ...own.map((x) => x.endAt!)].sort().at(-1)!, breakMinutes: Math.max(timer.break_minutes, ...own.map((x) => x.breakMinutes)), durationMinutes: null, type: timer.type, location: timer.location, projectId: null, note: null, source: 'timer', status: 'open' });
  }
  return [...entries.map(toEntry), ...plan, ...running];
}

export const netOf = (e: TimeEntry) => Math.max(0, e.startAt && e.endAt ? minutesBetween(e.startAt, e.endAt) - e.breakMinutes : (e.durationMinutes ?? 0));
