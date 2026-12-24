import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { assertRangeEditable, editRanges, withUserLock } from './locks';
import { insertEntry, softDeleteEntry, updateEntry, getEntry, type EntryRow } from './repo';
import { localDateTimeToInstant, minutesBetween, toISODate } from '@/domain/time';
import type { Session } from './auth';
import { assertCanManage, assertProject } from './team';

export const entrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  start: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  end: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  endNextDay: z.boolean().optional(),
  breakMinutes: z.number().int().min(0).max(600).default(0),
  durationMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  type: z.enum(['work', 'travel', 'oncall']).default('work'),
  location: z.enum(['office', 'remote', 'field']).default('office'),
  projectId: z.string().uuid().nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  userId: z.string().uuid().optional(), // admins may book for others
});
export type EntryPayload = z.infer<typeof entrySchema>;

export function toInstants(p: EntryPayload, timeZone: string): { startAt: string | null; endAt: string | null } {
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

function nextDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const n = new Date(Date.UTC(y, m - 1, d + 1));
  return n.toISOString().slice(0, 10);
}

export async function createEntry(db: DbClient, s: Session, actor: AuditActor, p: EntryPayload, timeZone: string): Promise<EntryRow> {
  const { id: userId } = await assertCanManage(db, s, p.userId);
  const { startAt, endAt } = toInstants(p, timeZone);
  if (!startAt && p.durationMinutes == null) throw new ApiError(400, 'Bitte Beginn/Ende oder eine Dauer angeben.');
  if (startAt && !endAt) throw new ApiError(400, 'Bitte ein Ende angeben.');
  await assertProject(db, s.org.id, p.projectId);
  return editRanges(db, s, [{ userId, from: p.date, to: p.date }], async (c) => {
    const row = await insertEntry(c, s.org.id, userId, s.user.id, {
      date: p.date,
      startAt,
      endAt,
      breakMinutes: p.breakMinutes ?? 0,
      durationMinutes: startAt ? null : (p.durationMinutes ?? null),
      type: p.type,
      location: p.location,
      projectId: p.projectId ?? null,
      note: p.note?.trim() || null,
      source: 'manual',
    });
    await audit(c, actor, s.org.id, 'entry.create', 'time_entry', row.id, null, row);
    return row;
  });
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

export async function patchEntry(db: DbClient, s: Session, actor: AuditActor, id: string, p: Partial<EntryPayload>, timeZone: string): Promise<EntryRow> {
  return editEntry(db, s, id, async (c, before) => {
    const merged: EntryPayload = {
      date: p.date ?? before.date,
      start: p.start === undefined ? (before.start_at ? toTime(before.start_at, timeZone) : null) : p.start,
      end: p.end === undefined ? (before.end_at ? toTime(before.end_at, timeZone) : null) : p.end,
      // new times say themselves whether the end is on the next day (end before start); otherwise it stays as it was
      endNextDay: p.endNextDay ?? (p.start === undefined && p.end === undefined && !!before.start_at && !!before.end_at && toISODate(before.end_at, timeZone) !== before.date),
      breakMinutes: p.breakMinutes ?? before.break_minutes,
      durationMinutes: p.durationMinutes === undefined ? before.duration_minutes : p.durationMinutes,
      type: p.type ?? before.type,
      location: p.location ?? before.location,
      projectId: p.projectId === undefined ? before.project_id : p.projectId,
      note: p.note === undefined ? before.note : p.note,
    };
    let { startAt, endAt } = toInstants(merged, timeZone);
    // Times that stay keep their instants: 02:30 happens twice when the clocks go back.
    const sameTimes = (a: string | null, b: string | null) => !!a && !!b && toISODate(a, timeZone) === toISODate(b, timeZone) && toTime(a, timeZone) === toTime(b, timeZone);
    if (sameTimes(startAt, before.start_at) && sameTimes(endAt, before.end_at)) [startAt, endAt] = [before.start_at, before.end_at];
    if (startAt && !endAt) throw new ApiError(400, 'Bitte ein Ende angeben.');
    await assertRangeEditable(c, s, before.user_id, merged.date, merged.date);
    if (merged.projectId !== before.project_id) await assertProject(c, s.org.id, merged.projectId);
    const row = await updateEntry(c, s.org.id, id, {
      date: merged.date,
      startAt,
      endAt,
      breakMinutes: merged.breakMinutes,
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

export async function removeEntry(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<void> {
  await editEntry(db, s, id, async (c, before) => {
    await softDeleteEntry(c, s.org.id, id);
    await audit(c, actor, s.org.id, 'entry.delete', 'time_entry', id, before, null);
  });
}

function toTime(iso: string, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso));
}
