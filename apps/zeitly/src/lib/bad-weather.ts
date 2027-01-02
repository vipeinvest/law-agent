import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { badWeatherYear, WEATHER, type Weather } from '@/domain/bad-weather';
import { byName } from '@/domain/by-name';
import { isoDate } from '@/domain/fields';
import { holidayMap } from '@/domain/holidays';
import { projectLabel } from '@/domain/project-label';
import { contractAt, employedWithin } from '@/domain/stays';
import { addDays, minutesBetween, monthRange, toISODate, toLocalTime, weekStart } from '@/domain/time';
import { expandAbsences, workdayOf } from '@/domain/workday';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { evaluateOrgMonth } from './export/common';
import { fmtDate } from './format';
import { closedFor, editRanges } from './locks';
import { orgRules, userEmployment, type OrgRow } from './org';
import { plannedByDay } from './period';
import { insertAbsence, listEntriesOf, listOrgAbsences, listProjects, toAbsence, visibleUsers, type PeriodRow, type TimerRow } from './repo';
import { listPublishedShifts } from './repo-v2';
import { withdrawAutoBookings } from './roster';
import { assertProject, plannedPeople } from './team';

/** Building companies enter hours lost to the weather; nobody else gets to see it. */
export const badWeather = (org: Pick<OrgRow, 'settings'>): boolean => org.settings?.badWeather === true;

export const badWeatherSchema = z.object({
  date: isoDate,
  userIds: z.array(z.string().uuid()).min(1).max(60).refine((ids) => new Set(ids).size === ids.length),
  /** null: whatever is missing of the day of each person. */
  minutes: z.number().int().min(1).max(720).nullable(),
  reason: z.enum(Object.keys(WEATHER) as [Weather, ...Weather[]]),
  projectId: z.string().uuid().nullable(),
});

export interface WeatherPerson {
  id: string;
  name: string;
  worked: number;
  /** Entered as bad weather already. */
  lost: number;
  /** Of the day by contract or roster, what neither work nor an absence nor a holiday fills. */
  open: number;
  /** Why nothing can be entered for this person; null when it can. */
  state: string | null;
}

/** What the people of the team have of a day, and what is missing. */
export async function badWeatherDay(db: DbClient, s: Session, date: string): Promise<WeatherPerson[]> {
  const [tz, rules] = [s.org.time_zone, orgRules(s.org)];
  const team = (await plannedPeople(db, s)).filter((u) => employedWithin(userEmployment(u), date, date));
  const ids = team.map((u) => u.id);
  const week = [weekStart(date), addDays(weekStart(date), 6)] as const;
  const [entries, absences, shifts, timers, periods] = [
    await listEntriesOf(db, s.org.id, ids, date, date),
    await listOrgAbsences(db, s.org.id, ...week, 'approved'),
    await listPublishedShifts(db, s.org.id, ...week),
    (await db.query<TimerRow>(`select * from zt_timers where user_id = any($1::uuid[]) and type <> 'oncall'`, [ids])).rows,
    (await db.query<{ user_id: string; status: PeriodRow['status'] }>(`select user_id, status from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and year = $3 and month = $4`, [s.org.id, ids, Number(date.slice(0, 4)), Number(date.slice(5, 7))])).rows,
  ];
  const holidays = holidayMap([...new Set(week.map((d) => Number(d.slice(0, 4))))], rules.extraHolidays);
  return team.map((u) => {
    const away = absences.filter((a) => a.user_id === u.id);
    const contract = contractAt(userEmployment(u, rules), date);
    const day = workdayOf(date, contract, holidays, expandAbsences(away.map(toAbsence), false, ...week), plannedByDay(shifts.filter((x) => x.user_id === u.id), away));
    const worked = entries.filter((e) => e.user_id === u.id && e.type !== 'oncall').reduce((n, e) => n + (e.start_at && e.end_at ? Math.max(0, minutesBetween(e.start_at, e.end_at) - e.break_minutes) : (e.duration_minutes ?? 0)), 0);
    const off = day.absences.reduce((n, a) => n + a.portion, day.holidayShare);
    const open = Math.max(0, Math.round(day.baseMinutes * (1 - off)) - worked);
    const clock = timers.find((t) => t.user_id === u.id && toISODate(t.started_at, tz) <= date);
    const state = contract.freelance
      ? 'Freier Vertrag: kein Schlechtwetter'
      : closedFor(s, periods.find((p) => p.user_id === u.id)?.status)
      ? 'Der Monat ist abgeschlossen'
      : clock
        ? `Die Uhr läuft seit ${toLocalTime(clock.started_at, tz)}, bitte zuerst beenden`
        : !day.baseMinutes || day.holidayShare >= 1
          ? 'An diesem Tag ist frei'
          : open
            ? null
            : off >= 1 && !away.some((a) => a.type === 'bad_weather')
              ? 'An diesem Tag abwesend'
              : 'Der Tag ist schon voll';
    const lost = day.absences.reduce((n, a) => n + (a.type === 'bad_weather' ? (a.minutes ?? 0) : 0), 0);
    return { id: u.id, name: u.name, worked, lost, open, state };
  });
}

/** The same hours for several people, each at most what the own day has left; all of them or nobody. */
export async function enterBadWeather(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof badWeatherSchema>): Promise<{ people: number; minutes: number }> {
  if (!badWeather(s.org)) throw new ApiError(403, 'Schlechtwetter ist in deinem Betrieb nicht eingeschaltet.');
  if (b.date > toISODate(new Date(), s.org.time_zone)) throw new ApiError(400, `Der ${fmtDate(b.date)} kommt erst.`);
  await assertProject(db, s.org.id, b.projectId);
  const team = new Set((await plannedPeople(db, s)).map((u) => u.id));
  if (b.userIds.some((id) => !team.has(id))) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  return editRanges(db, s, b.userIds.map((userId) => ({ userId, from: b.date, to: b.date })), async (c) => {
    const day = new Map((await badWeatherDay(c, s, b.date)).map((p) => [p.id, p]));
    let minutes = 0;
    for (const id of b.userIds) {
      const p = day.get(id);
      if (!p) throw new ApiError(409, `Jemand war am ${fmtDate(b.date)} nicht beschäftigt. Bitte die Seite neu laden.`);
      if (p.state) throw new ApiError(409, `${p.name}: ${p.state}.`);
      const own = Math.min(b.minutes ?? p.open, p.open);
      const row = await insertAbsence(c, s.org.id, id, s.user.id, { dateFrom: b.date, dateTo: b.date, type: 'bad_weather', halfDay: true, minutes: own, note: WEATHER[b.reason], status: 'approved', projectId: b.projectId });
      await audit(c, actor, s.org.id, 'absence.create', 'absence', row.id, null, row);
      await withdrawAutoBookings(c, s, actor, row);
      minutes += own;
    }
    return { people: b.userIds.length, minutes };
  });
}

export interface WeatherHours {
  id: string;
  name: string;
  personnelNo: string;
  minutes: number;
  /** Since November, with this month. */
  year: number;
  /** `over`: what the day has too much since hours of work were entered afterwards. */
  days: Array<{ id: string; date: string; minutes: number; reason: string; project: string; over: number }>;
}

/** Hours of a month by person, as the application to the BUAK needs them. */
export async function badWeatherList(db: DbClient, s: Session, year: number, month: number): Promise<WeatherHours[]> {
  const { from, to } = monthRange(year, month);
  const people = await visibleUsers(db, s.user, { includeInactive: true });
  const projects = new Map((await listProjects(db, s.org.id, false)).map((p) => [p.id, projectLabel(p)]));
  const all = await listOrgAbsences(db, s.org.id, badWeatherYear(from).from, to, 'approved');
  // somebody reported sick for the whole day afterwards has no bad weather
  const rows = all.filter((a) => a.type === 'bad_weather' && !all.some((x) => x.user_id === a.user_id && x.type === 'sick' && !x.half_day && x.date_from <= a.date_from && x.date_to >= a.date_from));
  const worked = await evaluateOrgMonth(db, s, year, month, [...new Set(rows.filter((a) => a.date_from >= from).map((a) => a.user_id))]);
  const overOn = (userId: string, date: string) => {
    const d = worked.employees.find((e) => e.user.id === userId)?.summary.days.find((x) => x.date === date);
    return d ? Math.max(0, d.workedMinutes + d.creditMinutes - d.targetMinutes) : 0;
  };
  return people
    .map((u) => {
      const own = rows.filter((a) => a.user_id === u.id).sort((a, b) => (a.date_from < b.date_from ? -1 : 1));
      const days = own.filter((a) => a.date_from >= from).map((a) => ({ id: a.id, date: a.date_from, minutes: a.minutes ?? 0, reason: a.note ?? '', project: projects.get(a.project_id ?? '') ?? '', over: own.findLast((x) => x.date_from === a.date_from) === a ? Math.min(a.minutes ?? 0, overOn(u.id, a.date_from)) : 0 }));
      const sum = (list: Array<{ minutes?: number | null }>) => list.reduce((n, a) => n + (a.minutes ?? 0), 0);
      return { id: u.id, name: u.name, personnelNo: u.personnel_no ?? '', minutes: sum(days), year: sum(own), days };
    })
    .filter((p) => p.days.length)
    .sort(byName);
}

