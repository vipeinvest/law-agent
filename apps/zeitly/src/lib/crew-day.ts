import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { dayOfWork, layDay } from '@/domain/crew-parts';
import { clockTime, isoDate } from '@/domain/fields';
import { placeSchema } from '@/domain/places';
import { contractAt, employedWithin } from '@/domain/stays';
import { addDays, minutesBetween, toISODate, toLocalTime } from '@/domain/time';
import { isTravel, type EntryLocation } from '@/domain/types';
import { ApiError } from './api';
import type { AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { bookEntry, toInstants } from './entries';
import { fmtDate, fmtH } from './format';
import { closedFor, editRanges } from './locks';
import { contractOn } from '@/domain/contract';
import { orgRules, userEmployment, type UserRow } from './org';
import { placeFor } from './places';
import { listEntriesOf, listOrgAbsences, type EntryRow, type PeriodRow, type TimerRow } from './repo';
import { assertProject, plannedPeople } from './team';

const MAX_PARTS = 10;
const part = z.object({
  type: z.enum(['work', 'travel']),
  start: clockTime,
  end: clockTime,
  breakMinutes: z.number().int().min(0).max(600).default(0),
  location: placeSchema,
  projectId: z.string().uuid().nullable().default(null),
  /** Travel: who drove. Everybody else was a passenger; by train nobody drives. */
  drivers: z.array(z.string().uuid()).max(60).default([]),
});
export const crewSchema = z.object({ date: isoDate, userIds: z.array(z.string().uuid()).min(1).max(60).refine((ids) => new Set(ids).size === ids.length), parts: z.array(part).min(1).max(MAX_PARTS) });
export type CrewPart = z.infer<typeof part>;

/** An evening that goes on after midnight and is longer than this has its times mixed up rather. */
const LONGEST_NIGHT = 780;
const durationOnly = (u: UserRow, org: Session['org'], date: string) => contractOn(contractAt(userEmployment(u, orgRules(org)), date), date).recordMode === 'duration_only';

/** One day for several people of the team: everybody gets every part, or nobody gets anything. */
export async function bookCrewDay(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof crewSchema>): Promise<{ people: number; created: number }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung für andere Mitarbeiter.');
  const tz = s.org.time_zone;
  if (b.date > toISODate(new Date(), tz)) throw new ApiError(400, `Der ${fmtDate(b.date)} kommt erst.`);
  const laid = layDay(b.parts);
  const parts = b.parts.map((p, i) => ({ ...p, ...laid[i] })).sort((x, y) => x.from - y.from);
  const nextDay = addDays(b.date, 1);
  for (const [i, p] of parts.entries()) {
    const minutes = p.to - p.from;
    if (minutes <= 0) throw new ApiError(400, `${p.start} bis ${p.end}: Das Ende muss nach dem Beginn liegen.`);
    if (p.end <= p.start && minutes > LONGEST_NIGHT) throw new ApiError(400, `${p.start} bis ${p.end} sind ${fmtH(minutes).replace(' h', '')} Stunden. Bitte Beginn und Ende prüfen.`);
    if (p.from >= 1440 && nextDay > toISODate(new Date(), tz)) throw new ApiError(400, `Der ${fmtDate(nextDay)} kommt erst.`);
    if (p.breakMinutes >= minutes) throw new ApiError(400, `${p.start} bis ${p.end}: Die Pause ist zu lang.`);
    if (i && p.from < parts[i - 1].to) throw new ApiError(400, 'Die Teile des Tages überschneiden sich.');
    if (p.drivers.some((id) => !b.userIds.includes(id))) throw new ApiError(400, 'Gefahren ist jemand, der an diesem Tag nicht dabei war.');
  }
  const team = await plannedPeople(db, s);
  const people = b.userIds.map((id) => {
    const u = team.find((x) => x.id === id);
    if (!u) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
    if (!employedWithin(userEmployment(u), b.date, b.date)) throw new ApiError(409, `${u.name} war am ${fmtDate(b.date)} nicht beschäftigt.`);
    return u;
  });
  const placed = parts.map((p) => ({ ...p, date: p.from >= 1440 ? nextDay : b.date, location: placeFor(s.org, p.location) }));
  for (const id of new Set(placed.map((p) => p.projectId))) await assertProject(db, s.org.id, id);
  const spans = placed.map((p) => toInstants({ date: p.date, start: p.start, end: p.end }, tz) as { startAt: string; endAt: string });
  return editRanges(db, s, people.map((u) => ({ userId: u.id, from: b.date, to: placed[placed.length - 1].date })), async (c) => {
    const ids = people.map((u) => u.id);
    const [entries, absences, clocks] = [await listEntriesOf(c, s.org.id, ids, addDays(b.date, -1), placed.some((p) => p.to > 1440) ? nextDay : b.date), await dayOff(c, s, b.date), await running(c, ids)];
    for (const u of people) {
      const own = entries.filter((e) => e.user_id === u.id);
      if (absences.has(u.id)) throw new ApiError(409, `${u.name} ist an diesem Tag abwesend. Bitte die Seite neu laden.`);
      if (own.some((e) => e.type !== 'oncall' && (durationOnly(u, s.org, b.date) ? e.date === b.date : inTheWay(e, b.date, spans)))) throw new ApiError(409, `${u.name} hat in dieser Zeit schon eine Buchung. Bitte die Seite neu laden.`);
      const clock = clocks.find((t) => t.user_id === u.id);
      if (clock && new Date(clock.started_at) < new Date(spans[spans.length - 1].endAt)) throw new ApiError(409, `Bei ${u.name} läuft in dieser Zeit die Uhr. Bitte zuerst beenden.`);
    }
    for (const u of people)
      for (const [i, p] of placed.entries()) {
        const type = p.type === 'travel' && !p.drivers.includes(u.id) ? ('ride' as const) : p.type;
        const hoursOnly = durationOnly(u, s.org, b.date);
        const times = hoursOnly
          ? { start: null, end: null, breakMinutes: pauseOf(placed, i), durationMinutes: minutesBetween(spans[i].startAt, spans[i].endAt) - p.breakMinutes }
          : { start: p.start, end: p.end, breakMinutes: p.breakMinutes };
        await bookEntry(c, s, actor, u.id, { date: hoursOnly ? b.date : p.date, ...times, type, location: p.location, projectId: p.projectId }, tz);
      }
    return { people: people.length, created: people.length * placed.length };
  });
}

/** Break of a part with the time since the one before: whoever records hours only has no times that would show it. */
const pauseOf = (parts: Array<{ from: number; to: number; breakMinutes: number }>, i: number) => Math.min(600, parts[i].breakMinutes + (i ? parts[i].from - parts[i - 1].to : 0));
/** Less than a minute is no overlap that anybody could see: a clock keeps the seconds. */
const inTheWay = (e: EntryRow, date: string, spans: Array<{ startAt: string; endAt: string }>) =>
  e.start_at && e.end_at ? spans.some((x) => Math.min(+new Date(e.end_at!), +new Date(x.endAt)) - Math.max(+new Date(e.start_at!), +new Date(x.startAt)) >= 60_000) : e.date === date;
const dayOff = async (db: DbClient, s: Session, date: string) => new Set((await listOrgAbsences(db, s.org.id, date, date, 'approved')).filter((a) => !a.half_day).map((a) => a.user_id));
const running = async (db: DbClient, ids: string[]) => (await db.query<TimerRow>(`select * from zt_timers where user_id = any($1::uuid[]) and type <> 'oncall'`, [ids])).rows;

export interface CrewPerson {
  id: string;
  name: string;
  /** Why nothing can be entered for this person; null when it can. */
  state: string | null;
  /** What is booked on that day already. */
  booked: string[];
}
export interface CrewBefore {
  date: string;
  userIds: string[];
  parts: Array<Omit<CrewPart, 'location'> & { location: EntryLocation }>;
}

/** What the page needs to know of a day, and the last day within two weeks that this person entered for several. */
export async function crewDay(db: DbClient, s: Session, date: string): Promise<{ people: CrewPerson[]; before: CrewBefore | null }> {
  const tz = s.org.time_zone;
  const team = (await plannedPeople(db, s)).filter((u) => employedWithin(userEmployment(u), date, date));
  const ids = team.map((u) => u.id);
  const [entries, absences, clocks, periods] = await Promise.all([
    listEntriesOf(db, s.org.id, ids, addDays(date, -14), date),
    dayOff(db, s, date),
    running(db, ids),
    db.query<{ user_id: string; status: PeriodRow['status'] }>(`select user_id, status from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and year = $3 and month = $4`, [s.org.id, ids, Number(date.slice(0, 4)), Number(date.slice(5, 7))]),
  ]);
  const people = team.map((u) => {
    const own = entries.filter((e) => e.user_id === u.id && e.date === date);
    const booked = own.map((e) => (e.start_at && e.end_at ? `${toLocalTime(e.start_at, tz)}–${toLocalTime(e.end_at, tz)}` : fmtH(e.duration_minutes ?? 0)));
    const clock = clocks.find((t) => t.user_id === u.id && toISODate(t.started_at, tz) <= date);
    return {
      id: u.id,
      name: u.name,
      state: absences.has(u.id) ? 'abwesend' : closedFor(s, periods.rows.find((p) => p.user_id === u.id)?.status) ? 'Monat abgeschlossen' : clock ? `Uhr läuft seit ${toLocalTime(clock.started_at, tz)}` : durationOnly(u, s.org, date) && own.some((e) => e.type !== 'oncall') ? `schon gebucht: ${booked.join(', ')}` : null,
      booked,
    };
  });
  return { people, before: lastCrew(ofEvening(entries.filter((e) => e.created_by === s.user.id && e.type !== 'oncall'), tz).filter((e) => e.date < date), tz) };
}

/** What begins after midnight and was entered together with the evening before belongs to its day. */
function ofEvening(entries: EntryRow[], tz: string): EntryRow[] {
  const together = new Map<string, EntryRow[]>();
  for (const e of entries) {
    const key = [e.user_id, +new Date(e.created_at)].join();
    together.set(key, [...(together.get(key) ?? []), e]);
  }
  return [...together.values()].flatMap((list) => [...dayOfWork(list, tz)].map(([e, date]) => ({ ...e, date })));
}

function lastCrew(entries: EntryRow[], tz: string): CrewBefore | null {
  for (const date of [...new Set(entries.map((e) => e.date))].sort().reverse()) {
    const crew = crewOn(date, entries.filter((e) => e.date === date), tz);
    if (crew) return crew;
  }
  return null;
}

/** Null when nobody was entered together with others, or only people without times. */
function crewOn(date: string, entries: EntryRow[], tz: string): CrewBefore | null {
  if (new Set(entries.map((e) => e.user_id)).size < 2) return null;
  const key = (e: EntryRow) => [isTravel(e.type), e.start_at, e.end_at, e.break_minutes, e.location, e.project_id].join();
  const byPart = new Map<string, EntryRow[]>();
  for (const e of entries.filter((x) => x.start_at && x.end_at)) byPart.set(key(e), [...(byPart.get(key(e)) ?? []), e]);
  // whoever records hours only belongs to those who got their times in the same moment
  const moment = (e: EntryRow) => +new Date(e.created_at);
  const withList = (lists: EntryRow[][]) => {
    const moments = new Set(lists.flat().map(moment));
    return entries.filter((e) => !e.start_at && e.duration_minutes !== null && moments.has(moment(e)));
  };
  // what several did together; a booking of one alone is none of the crew's, unless the others have no times
  const [lists, together] = [[...byPart.values()], [...byPart.values()].filter((list) => list.length > 1)];
  const hoursOnly = withList(together.length ? together : lists);
  const shared = (together.length ? together : lists.filter((list) => hoursOnly.some((e) => moment(e) === moment(list[0])))).sort(([x], [y]) => x.start_at!.localeCompare(y.start_at!)).slice(0, MAX_PARTS);
  if (!shared.length) return null;
  return {
    date,
    userIds: [...new Set([...shared.flat().map((e) => e.user_id), ...hoursOnly.map((e) => e.user_id)])],
    parts: shared.map((list) => ({
      type: isTravel(list[0].type) ? 'travel' : 'work',
      start: toLocalTime(list[0].start_at!, tz),
      end: toLocalTime(list[0].end_at!, tz),
      breakMinutes: list[0].break_minutes,
      location: list[0].location,
      projectId: list[0].project_id,
      drivers: list.filter((e) => e.type === 'travel').map((e) => e.user_id),
    })),
  };
}
