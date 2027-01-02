import 'server-only';
import type { DbClient } from '@/db/client';
import { forFarm } from '@/domain/farm';
import { breakSum, breakWithoutTimes } from '@/domain/breaks';
import { byName } from '@/domain/by-name';
import { averagingWeek } from '@/domain/averaging';
import { contractsBetween } from '@/domain/contract';
import { statutoryHolidaysAT, yearsInRange } from '@/domain/holidays';
import { addDays, isoWeekday, localDateTimeToInstant, monthRange, toISODate, formatMinutes } from '@/domain/time';
import type { ISODate, TimeEntry } from '@/domain/types';
import { isTravel } from '@/domain/types';
import { TYPE_LABELS } from './format';
import { ApiError } from './api';
import { hasRole, type Session } from './auth';
import { together } from './batch';
import { isForgotten, missingOf } from './open-points';
import { orgRules, type UserRow } from './org';
import { evaluateUserMonth, monthDue, monthKey, prevMonth, type EvaluatedPeriod } from './period';
import { isFrozenStatus, listEntriesOver, listProjects, presentBetween, toEntry, visibleUsersBetween, type TimerRow } from './repo';

/** At most a year at once, and only so many person-months that the file is ready before the connection times out. */
export const MAX_MONTHS = 12;
export const MAX_SHEETS = 600;

export interface InspectionRange {
  /** "2026-10" */
  from: string;
  to: string;
}
export interface InspectionPerson {
  user: UserRow;
  months: EvaluatedPeriod[];
  /** Runs now; its booking is among the others, without an end. */
  clock: TimerRow | null;
}
/** Work that began before the first month and went on in it, or still does: it stands in the month before. */
export interface CarriedOver {
  userId: string;
  name: string;
  entry: TimeEntry;
  work: string | null;
  travelCounts: boolean;
  timeZone: string;
}
export interface Inspection extends InspectionRange {
  people: InspectionPerson[];
  before: CarriedOver[];
  /** Whose records these are, for the cover. */
  scope: 'all' | 'team' | 'selected';
}

const split = (m: string): [number, number] => [Number(m.slice(0, 4)), Number(m.slice(5, 7))];

export function monthsOf({ from, to }: InspectionRange): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let m = split(to); monthKey(...m) >= from && out.length <= MAX_MONTHS; m = prevMonth(...m)) out.unshift(m);
  return out;
}

/** The last months up to the running one. */
export function lastMonths(count: number, timeZone: string): InspectionRange {
  const to = toISODate(new Date(), timeZone).slice(0, 7);
  let m = split(to);
  for (let i = 1; i < count; i++) m = prevMonth(...m);
  return { from: monthKey(...m), to };
}

function assertRange(r: InspectionRange, timeZone: string): void {
  if (r.from > r.to) throw new ApiError(400, 'Der erste Monat liegt nach dem letzten.');
  if (r.to > toISODate(new Date(), timeZone).slice(0, 7)) throw new ApiError(400, 'Der Zeitraum darf nicht in der Zukunft enden.');
  if (monthsOf(r).length > MAX_MONTHS) throw new ApiError(400, `Bitte höchstens ${MAX_MONTHS} Monate auf einmal.`);
}

/** Everybody the viewer sees who may have records in these months, by name. */
export async function inspectionPeople(db: DbClient, s: Session, r: InspectionRange): Promise<UserRow[]> {
  assertRange(r, s.org.time_zone);
  return visibleUsersBetween(db, s.user, monthRange(...split(r.from)).from, monthRange(...split(r.to)).to);
}

/** The months of these people as they are on record; a month without any duty to record time is left out. */
export async function loadInspection(db: DbClient, s: Session, r: InspectionRange, userIds: string[] = []): Promise<Inspection> {
  const all = await inspectionPeople(db, s, r);
  const chosen = (u: { id: string }) => !userIds.length || userIds.includes(u.id);
  const users = all.filter(chosen);
  const months = monthsOf(r);
  if (users.length * months.length > MAX_SHEETS) throw new ApiError(400, `Das sind zu viele Monate auf einmal (${users.length} Personen × ${months.length} Monate). Bitte einen kürzeren Zeitraum oder einzelne Personen auswählen.`);
  const tz = s.org.time_zone;
  const present: Array<Set<string>> = [];
  for (const [y, m] of months) {
    const { from, to } = monthRange(y, m);
    present.push(new Set((await presentBetween(db, s.org.id, users, from, to)).map((u) => u.id)));
  }
  const { rows: clocks } = await db.query<TimerRow>(`select * from zt_timers where org_id = $1 and user_id = any($2::uuid[])`, [s.org.id, users.map((u) => u.id)]);
  const people = await together(db, users, async (d, user): Promise<InspectionPerson | null> => {
    const clock = clocks.find((c) => c.user_id === user.id) ?? null;
    const evaluated: EvaluatedPeriod[] = [];
    for (const [i, [y, m]] of months.entries()) {
      const running = clock && toISODate(clock.started_at, tz).startsWith(monthKey(y, m)) ? clock : null;
      if (!present[i].has(user.id) && !running) continue;
      const e = await evaluateUserMonth(d, s.org, user, y, m, { balances: false });
      if (running || user.role === 'payroll' || monthDue(e)) evaluated.push(running ? withClock(e, running) : e);
    }
    return evaluated.length ? { user, months: evaluated, clock: evaluated.some((e) => e.summary.days.some((day) => day.entries.some((x) => x.id === CLOCK))) ? clock : null } : null;
  });
  return { ...r, people: people.filter((p) => p !== null), before: await carriedOver(db, s, r, chosen), scope: users.length < all.length ? 'selected' : hasRole(s.user, 'admin') || s.user.role === 'payroll' ? 'all' : 'team' };
}

const CLOCK = 'clock';
/** The running clock as a booking without an end: the beginning is on record already. */
const clockEntry = (c: TimerRow, date: ISODate): TimeEntry => ({ id: CLOCK, userId: c.user_id, date, startAt: new Date(c.started_at).toISOString(), endAt: null, breakMinutes: c.break_minutes, breaks: breakSum(c.breaks) === c.break_minutes ? c.breaks : null, durationMinutes: null, type: c.type, location: c.location, projectId: c.project_id, note: null, source: 'timer', status: 'open' });

function withClock(e: EvaluatedPeriod, c: TimerRow): EvaluatedPeriod {
  const date = toISODate(c.started_at, e.org.time_zone);
  const entry = clockEntry(c, date);
  return { ...e, summary: { ...e.summary, days: e.summary.days.map((d) => (d.date === date ? { ...d, entries: [...d.entries, entry] } : d)) } };
}

async function carriedOver(db: DbClient, s: Session, r: InspectionRange, chosen: (u: { id: string }) => boolean): Promise<CarriedOver[]> {
  const tz = s.org.time_zone;
  const first = `${r.from}-01`;
  const day = addDays(first, -1);
  const moment = localDateTimeToInstant(first, '00:00', tz);
  const users = (await visibleUsersBetween(db, s.user, day, first)).filter(chosen);
  const rows = await listEntriesOver(db, s.org.id, users.map((u) => u.id), day, moment);
  const { rows: clocks } = await db.query<TimerRow>(`select * from zt_timers where org_id = $1 and user_id = any($2::uuid[]) and started_at < $3 order by started_at`, [s.org.id, users.map((u) => u.id), moment]);
  const found = [...rows.map((x) => ({ userId: x.user_id, projectId: x.project_id, entry: toEntry(x) })), ...clocks.map((c) => ({ userId: c.user_id, projectId: c.project_id, entry: clockEntry(c, toISODate(c.started_at, tz)) }))];
  const projects = found.length ? await listProjects(db, s.org.id, false) : [];
  return found.map(({ userId, projectId, entry }) => ({ userId, name: users.find((u) => u.id === userId)!.name, entry, work: projects.find((p) => p.id === projectId)?.name ?? null, travelCounts: orgRules(s.org).travelCountsAsWork, timeZone: tz }));
}

/** What somebody should look at before the records are handed over. */
export interface Findings {
  /** Months not approved yet; the running month is never one of them. */
  open: string[];
  /** Working days without a booking or an absence. */
  missing: ISODate[];
  /** Days with a booking that has no end. */
  unfinished: ISODate[];
  /** Days with a break of which only the length is known, unless an agreement sets the breaks. */
  breaks: ISODate[];
  /** Days and weeks beyond the limits for working time, breaks and rest. */
  limits: Array<{ date: ISODate; message: string }>;
}

const RECORD_CODES = ['ENTRY_OPEN', 'ENTRY_OVERLAP', 'ENTRY_ON_ABSENCE_DAY', 'DURATION_ONLY_WITHOUT_DURATION', 'PLAN_ON_ABSENCE'];

export function findingsOf(p: InspectionPerson): Findings {
  const now = toISODate(new Date(), p.months[0].org.time_zone).slice(0, 7);
  const days = (of: (e: EvaluatedPeriod) => ISODate[]) => [...new Set(p.months.flatMap(of))];
  const withEntry = (test: (e: TimeEntry) => boolean) => (m: EvaluatedPeriod) => m.summary.days.filter((d) => d.entries.some(test)).map((d) => d.date);
  const stillWorking = (e: TimeEntry) => e.id === CLOCK && !isForgotten(p.clock!);
  return {
    open: p.months.filter((m) => !isFrozenStatus(m.period?.status)).map((m) => monthKey(m.summary.year, m.summary.month)).filter((m) => m < now),
    missing: days((m) => missingOf(m, [], p.clock)),
    unfinished: days(withEntry((e) => !!e.startAt && !e.endAt && !stillWorking(e))),
    breaks: days((m) => (m.rules.fixedBreakAgreement ? [] : withEntry(breakWithoutTimes)(m))),
    // what the flexitime agreement says is no limit of the law
    limits: p.months.flatMap((m) => m.summary.violations.filter((v) => v.severity !== 'info' && !RECORD_CODES.includes(v.code) && !v.code.startsWith('FLEX_')).map((v) => ({ date: v.date, message: v.message }))),
  };
}
export const hasFindings = (f: Findings): boolean => Object.values(f).some((list) => list.length > 0);

/** Months that still run or wait for approval. */
export const isOpen = (m: EvaluatedPeriod): boolean => !isFrozenStatus(m.period?.status);

/** How the working time is set, by the contracts of these months: more than one when it changed. */
export function modelsOf(months: EvaluatedPeriod[]): string[] {
  const models = months.flatMap((m) => contractsBetween(m.employment, m.summary.from, m.summary.to).map(({ contract: c }) => `${c.gleitzeit ? 'Gleitzeit' : c.targetMode === 'plan' ? 'Dienstplan' : 'feste Arbeitszeit'}${c.readinessWeekMinutes ? ` mit Arbeitsbereitschaft (12 h am Tag, ${formatMinutes(c.readinessWeekMinutes)} h in der Woche)` : ''}${averagingWeek(c) ? ` mit Durchrechnung (bis ${formatMinutes(averagingWeek(c))} h in der Woche)` : ''}`));
  return [...new Set(models)];
}

/** What began before the period and has no sheet of its first month to be named on. */
export const withoutSheet = (i: Inspection): CarriedOver[] => i.before.filter((b) => !i.people.some((p) => p.user.id === b.userId && monthKey(p.months[0].summary.year, p.months[0].summary.month) === i.from));

/** Papers that belong to the records but are not kept in Fairhours, as far as the settings call for them. */
export function papersOf(s: Session, i: Inspection): string[] {
  const months = i.people.flatMap((p) => p.months);
  const names = (test: (m: EvaluatedPeriod) => boolean) => [...new Set(i.people.filter((p) => p.months.some(test)).map((p) => p.user.name))];
  const who = (list: string[]) => (list.length > 3 ? `${list.length} Personen` : list.join(', '));
  const flexi = names((m) => modelsOf([m]).includes('Gleitzeit'));
  const duration = names((m) => m.employment.recordMode === 'duration_only');
  return [
    ...(flexi.length ? [`Gleitzeitvereinbarung (§ 4b AZG): ${who(flexi)}`] : []),
    ...(orgRules(s.org).fixedBreakAgreement || months.some((m) => m.rules.fixedBreakAgreement) ? ['Vereinbarung über die Lage der Pausen (§ 26 Abs 5 AZG)'] : []),
    ...(duration.length ? [`Nachweis, dass Arbeitszeit und Arbeitsort weitgehend selbst bestimmt werden (§ 26 Abs 3 AZG): ${who(duration)}`] : []),
    ...(specialWork(i).some((w) => w.day.includes('Sonntag')) ? ['Aufzeichnungen über Ersatzruhe nach Arbeit am Wochenende (§ 25 ARG)'] : []),
  ].map((text) => forFarm(orgRules(s.org), text));
}

export interface SpecialWork {
  date: ISODate;
  /** "Sonntag", the name of the holiday, or both */
  day: string;
  name: string;
  entry: TimeEntry;
  /** Kind of work as far as it is on record: the project, and whether it was travel. */
  work: string | null;
  timeZone: string;
}

/** Bookings that reach into a Sunday or a public holiday (§ 25 ARG), each once, by day. */
export function specialWork(i: Inspection): SpecialWork[] {
  const first = `${i.from}-01`;
  const holidays = new Map(yearsInRange(first, addDays(monthRange(...split(i.to)).to, 1)).flatMap((y) => statutoryHolidaysAT(y)).map((h) => [h.date, h.name]));
  const out: SpecialWork[] = [];
  const add = (name: string, entry: TimeEntry, project: string | null, tz: string, travelCounts: boolean) => {
    if (entry.type === 'oncall') return;
    const running = entry.id === CLOCK && !isForgotten({ started_at: entry.startAt!, type: entry.type });
    const last = entry.endAt ? toISODate(new Date(new Date(entry.endAt).getTime() - 1), tz) : running ? toISODate(new Date(), tz) : entry.date;
    const days: Array<[ISODate, string]> = [];
    for (let date = entry.date < first ? first : entry.date; date <= last; date = addDays(date, 1)) {
      const day = [holidays.get(date), isoWeekday(date) === 7 && 'Sonntag'].filter(Boolean).join(', ');
      if (day) days.push([date, day]);
    }
    if (!days.length) return;
    const travel = isTravel(entry.type) && `${TYPE_LABELS[entry.type]}${travelCounts ? '' : ' (keine Arbeitszeit)'}`;
    out.push({ date: days[0][0], day: days.map(([, day]) => day).join(', '), name, entry, work: [travel, project].filter(Boolean).join(', ') || null, timeZone: tz });
  };
  for (const b of i.before) add(b.name, b.entry, b.work, b.timeZone, b.travelCounts);
  for (const p of i.people) {
    for (const m of p.months) {
      for (const entry of m.summary.days.flatMap((d) => d.entries)) add(m.user.name, entry, m.projects.find((x) => x.id === entry.projectId)?.name ?? null, m.org.time_zone, m.rules.travelCountsAsWork);
    }
  }
  return out.sort((a, b) => (a.date + (a.entry.startAt ?? '')).localeCompare(b.date + (b.entry.startAt ?? '')) || byName(a, b));
}
