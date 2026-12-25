import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { addDays, isoWeekday, toISODate, toLocalTime } from '@/domain/time';
import { ApiError } from './api';
import type { AuditActor } from './audit';
import type { Session } from './auth';
import { bookEntry, entrySchema } from './entries';
import { fmtDate } from './format';
import { editRanges } from './locks';
import { placeFor } from './places';
import { listAbsences, listEntries } from './repo';
import type { OrgRow } from './org';
import { assertCanManage, assertProject } from './team';

const day = entrySchema.pick({ date: true, start: true, end: true, breakMinutes: true, durationMinutes: true });
export const daysSchema = entrySchema.pick({ location: true, projectId: true, userId: true }).extend({ days: z.array(day).min(1).max(31).refine((d) => new Set(d.map((x) => x.date)).size === d.length) });

/** Days without a booking get one each. A day that has one or an absence by now stops all of them, so that sending twice books nothing twice. */
export async function createDays(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof daysSchema>): Promise<number> {
  const { id: userId } = await assertCanManage(db, s, b.userId);
  const days = [...b.days].sort((x, y) => (x.date < y.date ? -1 : 1));
  const last = days[days.length - 1].date;
  if (last > toISODate(new Date(), s.org.time_zone)) throw new ApiError(400, `Der ${fmtDate(last)} kommt erst.`);
  const location = placeFor(s.org, b.location);
  await assertProject(db, s.org.id, b.projectId);
  const months = [...new Set(days.map((d) => d.date.slice(0, 7)))].map((m) => days.filter((d) => d.date.startsWith(m)));
  return editRanges(db, s, months.map((m) => ({ userId, from: m[0].date, to: m[m.length - 1].date })), async (c) => {
    const booked = new Set((await listEntries(c, s.org.id, userId, days[0].date, last)).map((e) => e.date));
    const away = (await listAbsences(c, s.org.id, userId, days[0].date, last)).filter((a) => a.status === 'approved' && !a.half_day);
    const taken = days.filter((d) => booked.has(d.date) || away.some((a) => a.date_from <= d.date && a.date_to >= d.date));
    if (taken.length) throw new ApiError(409, `Schon eingetragen: ${taken.map((d) => fmtDate(d.date)).join(', ')}. Bitte die Seite neu laden.`);
    for (const d of days) await bookEntry(c, s, actor, userId, { ...d, type: 'work', location, projectId: b.projectId }, s.org.time_zone);
    return days.length;
  });
}

/** What was booked on the same day of the week the last time, at most four weeks back. */
export interface LastTime {
  start: string | null;
  end: string | null;
  breakMinutes: number;
  durationMinutes: number | null;
}

export async function lastTimes(db: DbClient, org: OrgRow, userId: string, days: string[]): Promise<Record<string, LastTime>> {
  if (!days.length) return {};
  const work = (await listEntries(db, org.id, userId, addDays(days[0], -28), days[days.length - 1])).filter((e) => e.type === 'work' && (e.end_at || e.duration_minutes));
  const out: Record<string, LastTime> = {};
  for (const date of days) {
    const before = work.filter((e) => e.date < date && e.date >= addDays(date, -28) && isoWeekday(e.date) === isoWeekday(date)).map((e) => e.date).sort().at(-1);
    const [e, second] = work.filter((x) => x.date === before);
    if (!e || second) continue; // two shifts are not one line
    const [start, end] = [e.start_at, e.end_at].map((at) => at && toLocalTime(at, org.time_zone));
    if (start && start === end) continue; // on and off within a minute would read as a whole day
    out[date] = { start, end, breakMinutes: e.break_minutes, durationMinutes: e.duration_minutes };
  }
  return out;
}
