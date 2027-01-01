import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { assertRangeEditable, editRanges, withUserLock } from './locks';
import { insertEntry, softDeleteEntry, updateEntry, getEntry, isLockedStatus, listPeriodsBetween, type EntryRow } from './repo';
import { localDateTimeToInstant, minutesBetween, roundMinutes, toISODate, toLocalTime } from '@/domain/time';
import type { Session } from './auth';
import { breakKey, breaksFit, breakSum, breakTimes, placeBreaks } from '@/domain/breaks';
import { clockTime, isoDate } from '@/domain/fields';
import { placeSchema } from '@/domain/places';
import { splitBooking, workOf, type Booked } from '@/domain/split-entry';
import type { Break } from '@/domain/types';
import { ENTRY_TYPES } from '@/domain/types';
import { placeFor } from './places';
import { orgRules } from './org';
import { assertCanManage, assertProject } from './team';

export const entrySchema = z.object({
  date: isoDate,
  start: clockTime.nullable().optional(),
  end: clockTime.nullable().optional(),
  endNextDay: z.boolean().optional(),
  breakMinutes: z.number().int().min(0).max(600).default(0),
  /** Breaks with their times; breakMinutes then follows from them. */
  breaks: z.array(z.object({ start: clockTime, end: clockTime })).max(100).nullable().optional(),
  durationMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  type: z.enum(ENTRY_TYPES).default('work'),
  location: placeSchema.default('office'),
  projectId: z.string().uuid().nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  userId: z.string().uuid().optional(), // admins may book for others
});
export type EntryPayload = z.infer<typeof entrySchema>;

export function toInstants(p: Pick<EntryPayload, 'date' | 'start' | 'end' | 'endNextDay'>, timeZone: string): { startAt: string | null; endAt: string | null } {
  if (!p.start) return { startAt: null, endAt: null };
  const startAt = localDateTimeToInstant(p.date, p.start, timeZone);
  let endAt: string | null = null;
  if (p.end) {
    const endDate = p.endNextDay ? nextDay(p.date) : p.date;
    endAt = localDateTimeToInstant(endDate, p.end, timeZone);
    if (endAt <= startAt) {
      // tolerate implicit next-day end (e.g. 22:00–02:00)
      endAt = localDateTimeToInstant(nextDay(p.date), p.end, timeZone);
    }
    // by the clock on the wall: the night in autumn has an hour more
    if (endAt > localDateTimeToInstant(nextDay(p.date), p.start, timeZone)) throw new ApiError(400, 'Eine Buchung darf nicht länger als 24 Stunden sein.');
  }
  return { startAt, endAt };
}

/** Length and times of the breaks as they are booked. */
export function toBreaks(p: Pick<EntryPayload, 'date' | 'breakMinutes' | 'breaks'>, startAt: string | null, endAt: string | null, timeZone: string): { breakMinutes: number; breaks: Break[] | null } {
  if (!startAt || !endAt || !p.breaks?.length) return { breakMinutes: p.breakMinutes, breaks: null };
  const breaks = placeBreaks(p.breaks, startAt, endAt, p.date, timeZone);
  if ('error' in breaks) throw new ApiError(400, breaks.error);
  return { breakMinutes: breakSum(breaks), breaks };
}

function nextDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const n = new Date(Date.UTC(y, m - 1, d + 1));
  return n.toISOString().slice(0, 10);
}

/** `asked`: the change was checked when somebody asked for it. */
export async function createEntry(db: DbClient, s: Session, actor: AuditActor, p: EntryPayload, timeZone: string, asked = false): Promise<EntryRow> {
  const { id: userId } = await assertCanManage(db, s, p.userId);
  assertTimes(p, timeZone);
  const location = asked ? p.location : placeFor(s.org, p.location);
  await assertProject(db, s.org.id, p.projectId);
  return editRanges(db, s, [{ userId, from: p.date, to: p.date }], (c) => bookEntry(c, s, actor, userId, { ...p, location }, timeZone));
}

function assertTimes(p: EntryPayload, timeZone: string) {
  const at = toInstants(p, timeZone);
  if (!at.startAt && p.durationMinutes == null) throw new ApiError(400, 'Bitte Beginn/Ende oder eine Dauer angeben.');
  if (at.startAt && !at.endAt) throw new ApiError(400, 'Bitte ein Ende angeben.');
  return at;
}

/** Stores a booking whose person, place and project are checked already. Call it while the person is locked. */
export async function bookEntry(c: DbClient, s: Session, actor: AuditActor, userId: string, p: EntryPayload, timeZone: string): Promise<EntryRow> {
  const { startAt, endAt } = assertTimes(p, timeZone);
  const row = await insertEntry(c, s.org.id, userId, s.user.id, {
    date: p.date,
    startAt,
    endAt,
    ...toBreaks(p, startAt, endAt, timeZone),
    durationMinutes: startAt ? null : (p.durationMinutes ?? null),
    type: p.type,
    location: p.location,
    projectId: p.projectId ?? null,
    note: p.note?.trim() || null,
    source: 'manual',
  });
  await audit(c, actor, s.org.id, 'entry.create', 'time_entry', row.id, null, row);
  return row;
}

/** Runs a change of an existing booking with the booking as it is once nobody else can change it any more. */
async function editEntry<T>(db: DbClient, s: Session, id: string, fn: (c: DbClient, before: EntryRow) => Promise<T>): Promise<T> {
  const found = await getEntry(db, s.org.id, id);
  if (!found) throw new ApiError(404, 'Buchung nicht gefunden.');
  await assertCanManage(db, s, found.user_id);
  return withUserLock(db, found.user_id, async (c) => {
    const before = await getEntry(c, s.org.id, id);
    if (!before) throw new ApiError(404, 'Buchung nicht gefunden.');
    await assertRangeEditable(c, s, before.user_id, before.date, before.date);
    return fn(c, before);
  });
}

/** The breaks of a changed booking. Who sends only the length keeps the times as long as they still fit. */
export function breaksAfter(before: EntryRow, p: Pick<EntryPayload, 'date' | 'breakMinutes' | 'breaks'>, startAt: string | null, endAt: string | null, timeZone: string): ReturnType<typeof toBreaks> {
  const known = breakTimes(before.breaks, timeZone);
  const keep = p.breaks === undefined ? p.breakMinutes === before.break_minutes : breakKey(p.breaks) === breakKey(known);
  if (!keep || !known) return toBreaks(p, startAt, endAt, timeZone);
  // breaks that still fit stay as they are: 02:10 happens twice when the clocks go back
  if (p.date === before.date && breaksFit(before.breaks!, startAt, endAt, before.break_minutes)) return { breakMinutes: before.break_minutes, breaks: before.breaks };
  if (p.breaks) return toBreaks(p, startAt, endAt, timeZone);
  const moved = startAt && endAt ? placeBreaks(known, startAt, endAt, p.date, timeZone) : null;
  return { breakMinutes: p.breakMinutes, breaks: moved && !('error' in moved) && breakSum(moved) === p.breakMinutes ? moved : null };
}

export async function patchEntry(db: DbClient, s: Session, actor: AuditActor, id: string, p: Partial<EntryPayload>, timeZone: string, asked = false): Promise<EntryRow> {
  return editEntry(db, s, id, async (c, before) => {
    const merged: EntryPayload = {
      date: p.date ?? before.date,
      start: p.start === undefined ? (before.start_at ? toLocalTime(before.start_at, timeZone) : null) : p.start,
      end: p.end === undefined ? (before.end_at ? toLocalTime(before.end_at, timeZone) : null) : p.end,
      // new times say themselves whether the end is on the next day (end before start); otherwise it stays as it was
      endNextDay: p.endNextDay ?? (p.start === undefined && p.end === undefined && !!before.start_at && !!before.end_at && toISODate(before.end_at, timeZone) !== before.date),
      breakMinutes: p.breakMinutes ?? before.break_minutes,
      breaks: p.breaks,
      durationMinutes: p.durationMinutes === undefined ? before.duration_minutes : p.durationMinutes,
      type: p.type ?? before.type,
      location: p.location ?? before.location,
      projectId: p.projectId === undefined ? before.project_id : p.projectId,
      note: p.note === undefined ? before.note : p.note,
    };
    let { startAt, endAt } = toInstants(merged, timeZone);
    // the same day and times as before: on the night the clocks go back, 02:50 to 02:10 can be twenty minutes
    const asBefore = !!before.start_at && !!before.end_at && merged.date === before.date && merged.start === toLocalTime(before.start_at, timeZone) && merged.end === toLocalTime(before.end_at, timeZone) && (p.endNextDay === undefined || p.endNextDay === (toISODate(before.end_at, timeZone) !== before.date));
    // Times that stay keep their instants: 02:30 happens twice when the clocks go back.
    const sameTimes = (a: string | null, b: string | null) => !!a && !!b && toISODate(a, timeZone) === toISODate(b, timeZone) && toLocalTime(a, timeZone) === toLocalTime(b, timeZone);
    const [sameStart, sameEnd] = [sameTimes(startAt, before.start_at), sameTimes(endAt, before.end_at)];
    const kept = [sameStart ? before.start_at : startAt, sameEnd ? before.end_at : endAt];
    if (asBefore) [startAt, endAt] = [before.start_at, before.end_at];
    else if ((sameStart && sameEnd) || (kept[0] && kept[1] && new Date(kept[0]) < new Date(kept[1]))) [startAt, endAt] = kept;
    const pause = breaksAfter(before, merged, startAt, endAt, timeZone);
    if (startAt && !endAt) throw new ApiError(400, 'Bitte ein Ende angeben.');
    await assertRangeEditable(c, s, before.user_id, merged.date, merged.date);
    if (!asked) merged.location = placeFor(s.org, merged.location, before.location);
    if (merged.projectId !== before.project_id) await assertProject(c, s.org.id, merged.projectId);
    const row = await updateEntry(c, s.org.id, id, {
      date: merged.date,
      startAt,
      endAt,
      ...pause,
      durationMinutes: startAt ? null : (merged.durationMinutes ?? null),
      type: merged.type,
      location: merged.location,
      projectId: merged.projectId ?? null,
      note: merged.note?.trim() || null,
      source: before.user_id !== s.user.id ? 'correction' : before.source,
    });
    await audit(c, actor, s.org.id, 'entry.update', 'time_entry', id, before, row);
    return row;
  });
}

/**
 * Puts a booking on another project and leaves everything else as it is, also where it came from: it stays a stamp or
 * a booking from the plan. Months that were handed in are left alone, also by admins. False: it is on that project already.
 */
export async function moveToProject(db: DbClient, s: Session, actor: AuditActor, id: string, projectId: string | null): Promise<boolean> {
  return editEntry(db, s, id, async (c, before) => {
    if ((await listPeriodsBetween(c, s.org.id, before.user_id, before.date, before.date)).some((p) => isLockedStatus(p.status))) throw new ApiError(409, 'Der Monat ist schon eingereicht oder abgeschlossen.');
    if (before.project_id === projectId) return false;
    // a booking made from the plan by itself still goes when a day off is approved later (see withdrawAutoBookings)
    const { rows } = await c.query<EntryRow>(`update zt_time_entries set project_id = $3, updated_at = case when source = 'plan' and created_by is null and updated_at = created_at then updated_at else now() end where org_id = $1 and id = $2 returning *`, [s.org.id, id, projectId]);
    await audit(c, actor, s.org.id, 'entry.update', 'time_entry', id, before, rows[0]);
    return true;
  });
}

export const splitSchema = z.object({ parts: z.array(z.object({ projectId: z.string().uuid().nullable(), minutes: z.number().int().min(1).max(1440), note: z.string().max(500).nullable().optional() })).min(1).max(20) });

/** Gives some of the hours of a booking to other projects; what is left stays with it. Times, pause, kind and place of the whole stay the same. */
export async function splitEntry(db: DbClient, s: Session, actor: AuditActor, id: string, parts: z.infer<typeof splitSchema>['parts'], timeZone: string): Promise<EntryRow[]> {
  return editEntry(db, s, id, async (c, before) => {
    if (before.start_at && !before.end_at) throw new ApiError(400, 'Bitte ein Ende angeben.');
    for (const projectId of new Set(parts.map((p) => p.projectId))) if (projectId !== before.project_id) await assertProject(c, s.org.id, projectId);
    const whole: Booked = { startAt: before.start_at, endAt: before.end_at, breakMinutes: before.break_minutes, breaks: before.breaks ?? null, durationMinutes: before.duration_minutes };
    const pieces = splitBooking(whole, parts.map((p) => p.minutes));
    if (!pieces) throw new ApiError(400, 'Das ist mehr, als in der Buchung steht.');
    // every booking is rounded by itself: together they must not become more or less than the whole was
    const { roundingMinutes: step } = orgRules(s.org);
    const rounded = (b: Booked) => roundMinutes(workOf(b), step);
    if (pieces.reduce((n, x) => n + rounded(x), 0) !== roundMinutes(workOf(whole), step)) throw new ApiError(400, `Eure Zeiten werden gerundet. Bitte in Schritten von ${step} Minuten aufteilen.`);
    const source = before.user_id !== s.user.id ? 'correction' : before.source;
    const about = parts.map((p) => ({ projectId: p.projectId, note: p.note?.trim() || null }));
    if (pieces.length > parts.length) about.unshift({ projectId: before.project_id, note: before.note });
    // a part that begins after midnight is on the day it begins, as when the clock is switched there
    const days = pieces.map((x, i) => (i && x.startAt ? toISODate(x.startAt, timeZone) : before.date));
    await assertRangeEditable(c, s, before.user_id, before.date, days[days.length - 1]);
    const out: EntryRow[] = [];
    for (const [i, piece] of pieces.entries()) {
      const row = i ? await insertEntry(c, s.org.id, before.user_id, s.user.id, { date: days[i], type: before.type, location: before.location, source, ...piece, ...about[i] }) : await updateEntry(c, s.org.id, id, { source, ...piece, ...about[i] });
      await audit(c, actor, s.org.id, i ? 'entry.create' : 'entry.update', 'time_entry', row.id, i ? null : before, row);
      out.push(row);
    }
    return out;
  });
}

export async function removeEntry(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<void> {
  await editEntry(db, s, id, async (c, before) => {
    await softDeleteEntry(c, s.org.id, id);
    await audit(c, actor, s.org.id, 'entry.delete', 'time_entry', id, before, null);
  });
}
