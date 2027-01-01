import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { placesOf } from '@/domain/places';
import { addDays, toISODate, toLocalTime } from '@/domain/time';
import { todayState, type TodayState } from '@/domain/today';
import type { EntryType } from '@/domain/types';
import { ABSENCE_LABELS, absenceLabel, fmtDateTime, fmtTime, placeLabel, partOfDay } from './format';
import { isForgotten } from './open-points';
import type { OrgRow, UserRow } from './org';
import type { EvaluatedPeriod } from './period';
import { recordsTime, usesClock, type AbsenceRow } from './repo';
import { listPublishedShifts } from './repo-v2';

export interface ClockNow {
  user_id: string;
  name: string;
  started_at: string;
  location: string;
  type: EntryType;
  break_started_at: string | null;
}
export interface TodayRow {
  userId: string;
  name: string;
  state: TodayState;
  detail: string;
  onBreak: boolean;
  /** Only of those who are missing, and of those who are free and might stand in: that is when somebody calls. */
  phone: string | null;
  /** Start of the shift the state is about. */
  start: string | null;
}

/** Who is there, who is away and who is missing according to the published plan. `employees` are evaluated for the current month. */
export async function todayBoard(db: DbClient, org: OrgRow, employees: Array<Pick<EvaluatedPeriod, 'user' | 'summary'>>, clocks: ClockNow[], requests: AbsenceRow[], at = new Date()): Promise<TodayRow[]> {
  const tz = org.time_zone;
  const usual = placesOf(org.settings).standard;
  const today = toISODate(at, tz);
  // a forgotten clock says nothing about today; it is listed under "Zu klären"
  const people = employees.filter((e) => e.user.active && recordsTime(e.user) && !clocks.some((c) => c.user_id === e.user.id && isForgotten(c)));
  const shifts = await listPublishedShifts(db, org.id, today, today);
  const { rows: entries } = await db.query<{ user_id: string; end_at: string | null }>(`select user_id, end_at from zt_time_entries where org_id = $1 and date = $2 and deleted_at is null and user_id = any($3::uuid[]) order by end_at`, [org.id, today, people.map((e) => e.user.id)]);
  const { rows: stamped } = await db.query<{ user_id: string }>(`select distinct user_id from zt_time_entries where org_id = $1 and source = 'timer' and deleted_at is null and date between $2 and $3`, [org.id, addDays(today, -21), today]);
  // whoever has done neither yet is new and expected at the clock; a day or two put in by somebody else says nothing
  const { rows: byHand } = await db.query<{ user_id: string }>(`select user_id from zt_time_entries where org_id = $1 and source in ('manual','plan') and deleted_at is null and date between $2 and $3 group by user_id having count(distinct date) > 2`, [org.id, addDays(today, -92), today]);
  const { rows: pins } = await db.query<{ user_id: string }>(`select user_id from zt_pins where org_id = $1`, [org.id]);
  /** The time account has begun, and the person has not left. */
  const isHere = (u: UserRow) => ((e) => (e?.trackingStart ?? '') <= today && (e?.endDate || '9999') >= today)(u.employment as { trackingStart?: string; endDate?: string | null } | null);
  const rows = people.map(({ user, summary }) => {
    const clock = clocks.find((c) => c.user_id === user.id);
    const own = entries.filter((e) => e.user_id === user.id);
    const day = summary.days.find((d) => d.date === today);
    const request = requests.find((r) => r.user_id === user.id && r.date_from <= today && r.date_to >= today);
    const { state, shift } = todayState({
      now: toLocalTime(at, tz),
      day,
      usesClock: usesClock(user, org) && isHere(user) && (stamped.some((x) => x.user_id === user.id) || !!user.invited_at || !!user.last_login_at || pins.some((x) => x.user_id === user.id)) && !(user.employment as { autoAdoptPlan?: boolean } | null)?.autoAdoptPlan && (stamped.some((x) => x.user_id === user.id) || !byHand.some((x) => x.user_id === user.id)),
      shifts: shifts.filter((x) => x.user_id === user.id).map((x) => ({ start: x.start_time, end: x.end_time })),
      clock: clock ? { startedAt: clock.started_at, onBreak: !!clock.break_started_at } : null,
      entries: own.map((e) => ({ end: e.end_at && (toISODate(e.end_at, tz) > today ? '24:00' : toLocalTime(e.end_at, tz)) })),
      requested: request && { type: request.type, halfDay: request.half_day },
    });
    const last = own.at(-1)?.end_at;
    const away = (day && absenceLabel(day)) || (request ? `${ABSENCE_LABELS[request.type]}${partOfDay(request, undefined, '½')} beantragt` : '');
    const planned = shift && `geplant ${shift.start}–${shift.end}`;
    const main = {
      late: planned,
      planned,
      working: clock && `seit ${toISODate(clock.started_at, tz) === today ? fmtTime(clock.started_at, tz) : fmtDateTime(clock.started_at, tz)}${clock.location === usual ? '' : `, ${placeLabel(clock.location)}`}`,
      expected: shift && `ab ${shift.start}`,
      away: null,
      done: last && `bis ${fmtTime(last, tz)}`,
      open: planned,
      off: null,
    }[state];
    return { userId: user.id, name: user.name, state, detail: [main, away].filter(Boolean).join(', '), onBreak: !!clock?.break_started_at, phone: ((state === 'late' || (state === 'off' && isHere(user))) && user.phone) || null, start: shift?.start ?? null, sort: shift?.start ?? clock?.started_at ?? '' };
  });
  return rows.sort((a, b) => a.sort.localeCompare(b.sort) || byName(a, b)).map(({ sort: _sort, ...r }) => r);
}
