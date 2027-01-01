import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { dayOfWork } from '@/domain/crew-parts';
import { isoDate } from '@/domain/fields';
import { addDays, minutesBetween, monthRange, toISODate, toLocalTime } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import type { OrgMonth } from './export/common';
import { inTx, lockUsers } from './locks';
import type { UserRow } from './org';
import { listEntriesOf, listOrgAbsences, visibleUsers } from './repo';
import { listPublishedShifts } from './repo-v2';

/**
 * People hired by the day, for less than a week at a time. Each of their days is registered with the health insurance
 * before the work begins (ASVG § 33), and taken back when nobody came.
 */
export interface CasualDay {
  userId: string;
  name: string;
  date: ISODate;
  /** `late`: has worked already; `cancel`: registered, but there is no work on that day. */
  state: 'open' | 'late' | 'cancel';
  /** When the work of the day begins or began. */
  start: string | null;
}

const BACK = 14;
const AHEAD = 14;
export const isCasual = (u: Pick<UserRow, 'employment'>): boolean => !!u.employment?.casual;

/** What is left to do, from two weeks back to two weeks ahead. Only published shifts: a draft may still change. */
export async function openCasual(db: DbClient, s: Session): Promise<CasualDay[]> {
  const people = (await visibleUsers(db, s.user)).filter(isCasual);
  if (!people.length) return [];
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  const [from, to] = [addDays(today, -BACK), addDays(today, AHEAD)];
  const ids = people.map((u) => u.id);
  const [shifts, entries, { rows: clocks }, absences, { rows: registered }] = [
    await listPublishedShifts(db, s.org.id, from, to, ids),
    (await listEntriesOf(db, s.org.id, ids, addDays(from, -1), to)).filter((e) => e.type !== 'oncall'),
    await db.query<{ user_id: string; started_at: string }>(`select user_id, started_at from zt_timers where org_id = $1 and user_id = any($2::uuid[])`, [s.org.id, ids]),
    (await listOrgAbsences(db, s.org.id, from, to, 'approved')).filter((a) => !a.half_day && !a.minutes),
    await db.query<{ user_id: string; date: string }>(`select user_id, to_char(date, 'YYYY-MM-DD') as date from zt_casual_days where org_id = $1 and user_id = any($2::uuid[]) and date between $3 and $4`, [s.org.id, ids, from, to]),
  ];
  const first = (times: string[]) => times.sort()[0] ?? null;
  const out: CasualDay[] = [];
  for (const u of people) {
    const mine = <T extends { user_id: string | null }>(rows: T[]) => rows.filter((x) => x.user_id === u.id);
    const [plan, known] = [mine(shifts), mine(registered).map((d) => d.date)];
    // an evening that goes on after midnight is one day of work
    const done = [...dayOfWork([...mine(entries), ...mine(clocks).map((c) => ({ date: toISODate(c.started_at, tz), start_at: c.started_at, end_at: null }))], tz)].map(([e, date]) => ({ date, start_at: e.start_at }));
    const away = (date: string) => mine(absences).some((a) => a.date_from <= date && a.date_to >= date);
    for (const date of [...new Set([...plan, ...done].map((x) => x.date).concat(known))].filter((d) => d >= from)) {
      const began = done.flatMap((e) => (e.date === date && e.start_at ? [+new Date(e.start_at)] : [])).sort((a, b) => a - b)[0];
      const worked = done.some((e) => e.date === date);
      const planned = date >= today && !away(date) ? first(plan.flatMap((x) => (x.date === date ? [x.start_time] : []))) : null;
      const day = { userId: u.id, name: u.name, date };
      if (known.includes(date)) {
        if (!worked && !planned) out.push({ ...day, state: 'cancel', start: null });
      } else if (worked) out.push({ ...day, state: 'late', start: began ? toLocalTime(new Date(began).toISOString(), tz) : null });
      else if (planned) out.push({ ...day, state: 'open', start: planned });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || byName(a, b));
}

export const casualSchema = z.object({ action: z.enum(['done', 'undo']), days: z.array(z.object({ userId: z.string().uuid(), date: isoDate })).min(1).max(500) });

/** Registered, or taken back. */
export async function markCasual(db: Db, s: Session, actor: AuditActor, { action, days }: z.infer<typeof casualSchema>): Promise<void> {
  const people = await visibleUsers(db, s.user);
  for (const d of days) {
    const u = people.find((x) => x.id === d.userId);
    if (!u) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
    if (action === 'done' && !isCasual(u)) throw new ApiError(400, `${u.name} ist nicht fallweise beschäftigt.`);
  }
  await inTx(db, async (c) => {
    await lockUsers(c, [...new Set(days.map((d) => d.userId))]);
    for (const d of days) {
      const { rows } = await c.query(
        action === 'done'
          ? `insert into zt_casual_days (org_id, user_id, date, created_by, created_at) values ($1,$2,$3,$4,$5) on conflict (user_id, date) do nothing returning id`
          : `delete from zt_casual_days where org_id = $1 and user_id = $2 and date = $3 returning id`,
        [s.org.id, d.userId, d.date, ...(action === 'done' ? [s.user.id, new Date()] : [])],
      );
      if (rows.length) await audit(c, actor, s.org.id, action === 'done' ? 'casual.registered' : 'casual.undone', 'user', d.userId, null, { date: d.date });
    }
  });
}

export interface CasualWork {
  pn: string;
  name: string;
  date: ISODate;
  minutes: number;
  /** The day it was marked as registered. */
  registered: ISODate | null;
}

/** For payroll: each day of work of these people in the month, because each is reported on its own. */
export async function casualWork(db: DbClient, s: Session, data: OrgMonth): Promise<CasualWork[]> {
  const people = data.employees.filter((e) => isCasual(e.user));
  if (!people.length) return [];
  const { from, to } = monthRange(data.year, data.month);
  const ids = people.map((e) => e.user.id);
  const before = addDays(from, -1);
  const { rows } = await db.query<{ user_id: string; date: string; created_at: string }>(`select user_id, to_char(date, 'YYYY-MM-DD') as date, created_at from zt_casual_days where org_id = $1 and user_id = any($2::uuid[]) and date between $3 and $4`, [s.org.id, ids, before, to]);
  const entries = (await listEntriesOf(db, s.org.id, ids, before, to)).filter((e) => e.type !== 'oncall');
  const tz = s.org.time_zone;
  return people.flatMap((e) => {
    const registered = (date: ISODate) => ((at) => (at ? toISODate(new Date(at), tz) : null))(rows.find((r) => r.user_id === e.user.id && r.date === date)?.created_at);
    const line = (date: ISODate, minutes: number, known = date) => ({ pn: e.user.personnel_no ?? '', name: e.user.name, date, minutes, registered: registered(known) });
    const left = new Map(e.summary.days.map((d) => [d.date, d.workedMinutes]));
    const out: CasualWork[] = [];
    // what went on after midnight was registered with the evening; the first of a month stays in its month
    for (const [x, evening] of dayOfWork(entries.filter((x) => x.user_id === e.user.id), tz)) {
      if (evening === x.date || !x.start_at || !x.end_at) continue;
      const minutes = Math.min(left.get(x.date) ?? 0, minutesBetween(x.start_at, x.end_at) - x.break_minutes);
      if (minutes <= 0) continue;
      left.set(x.date, left.get(x.date)! - minutes);
      if (evening < from) out.push(line(x.date, minutes, evening));
      else left.set(evening, (left.get(evening) ?? 0) + minutes);
    }
    return [...out, ...[...left].filter(([, minutes]) => minutes > 0).map(([date, minutes]) => line(date, minutes))].sort((a, b) => a.date.localeCompare(b.date));
  });
}
