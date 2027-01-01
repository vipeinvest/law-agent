import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { budgetPercent } from '@/domain/budget';
import { isoDate } from '@/domain/fields';
import { entryNetMinutes } from '@/domain/rules';
import { addDays, monthRange } from '@/domain/time';
import type { EntryLocation, EntryType, ISODate } from '@/domain/types';
import { isTravel } from '@/domain/types';
import type { AuditActor } from './audit';
import { ApiError } from './api';
import { hasRole, type Session } from './auth';
import { hourlyRate } from './departments';
import { moveToProject } from './entries';
import { hoursDecimal } from './export/common';
import { orgRules, type OrgRow, type UserRow } from './org';
import { prevMonth } from './period';
import { isFrozenStatus, isLockedStatus, listOrgEntries, listProjectEntries, visibleUsers, toEntry, type EntryRow, type PeriodRow, type ProjectRow } from './repo';
import { groupsOf, type RateGroup } from './rate-groups';
import { assertProject } from './team';

/** What stands for bookings without a project in the address and in the calls. */
export const NO_PROJECT = 'ohne';

export interface ReportLine {
  id: string;
  date: ISODate;
  userId: string;
  name: string;
  type: EntryType;
  location: EntryLocation;
  start: string | null;
  end: string | null;
  minutes: number;
  /** Already taken off the minutes. */
  pause: number;
  /** An apprentice or helper, for whom the customer may pay less. */
  helper: boolean;
  /** What the customer pays for them where the rate goes by the person. */
  group: RateGroup | null;
  note: string | null;
  /** The note without what the app itself wrote into it: who ended a clock and why is not for customers. */
  done: string;
  /** The person was removed from the company; their bookings only stay on record. */
  gone: boolean;
  /** The month is handed in or closed: the booking cannot be changed any more. */
  locked: boolean;
}

export interface ProjectReport {
  lines: ReportLine[];
  /** Hours per person, most first. */
  people: Array<{ name: string; minutes: number }>;
  work: number;
  travel: number;
  /** Clocks that are still running on the project, and bookings whose end is missing. */
  running: number;
  /** There is more on the project from people who were left out. */
  others: boolean;
  /** People and months that are not approved yet, so that hours can still change. */
  open: Array<{ name: string; year: number; month: number }>;
}

/** What the customer gets to see, as chosen on the page. */
export interface ReportView {
  names: boolean;
  notes: boolean;
  times: boolean;
  travel: boolean;
  amounts: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Longest span of a list. */
const MOST_DAYS = 400;

/** Span and choices from the address. Names are left out unless they are asked for. `f` says that the form was sent: then a missing tick means no. */
export function readReport(q: Record<string, string | undefined>, today: ISODate): { from: ISODate; to: ISODate; view: ReportView } {
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  // early in a month the last one is billed
  const usual = Number(today.slice(8)) <= 10 ? monthRange(...prevMonth(y, m)) : monthRange(y, m);
  const valid = (d: string | undefined): d is string => !!d && DAY.test(d) && isoDate.safeParse(d).success;
  let [from, to] = valid(q.von) && valid(q.bis) ? [q.von, q.bis] : [usual.from, usual.to];
  if (from > to) [from, to] = [to, from];
  if (to > addDays(from, MOST_DAYS)) to = addDays(from, MOST_DAYS);
  const tick = (key: string, usually: boolean) => (q.f ? q[key] === '1' : usually);
  return { from, to, view: { names: tick('namen', false), notes: tick('notizen', true), times: tick('zeiten', false), travel: tick('reise', true), amounts: tick('betrag', true) } };
}
/** The same choices as an address, for the files. */
export const reportQuery = (from: ISODate, to: ISODate, v: ReportView): string =>
  new URLSearchParams({ von: from, bis: to, f: '1', ...(v.names && { namen: '1' }), ...(v.notes && { notizen: '1' }), ...(v.times && { zeiten: '1' }), ...(v.travel && { reise: '1' }), ...(v.amounts && { betrag: '1' }) }).toString();

/** Admins see everybody's hours with rates and amounts, whoever leads a team those of the own people without. */
export async function projectsFor(db: DbClient, s: Session): Promise<{ projects: RatedProject[]; only?: Set<string> }> {
  const projects = await ratedProjects(db, s.org.id);
  if (hasRole(s.user, 'admin')) return { projects };
  return { projects: projects.map((p) => ({ ...p, ...WITHOUT_PRICES })), only: new Set((await visibleUsers(db, s.user, { includeInactive: true })).map((u) => u.id)) };
}

/** `helperRate` and `travelRate` only where they differ from the rate; a project with a `monthlyPrice` or a `fixedPrice` for all of it has none of them. `plannedMinutes`: the hours a month it was worked out with, `budgetMinutes`: those for the whole project, `priorMinutes`: spent before they were kept here. */
export type RatedProject = ProjectRow & Record<Price, number | null> & Record<Hours, number | null> & { /** The rate goes by the group of whoever worked. */ byGroup: boolean };
type Price = 'rate' | 'helperRate' | 'travelRate' | 'monthlyPrice' | 'fixedPrice';
type Hours = 'plannedMinutes' | 'budgetMinutes' | 'priorMinutes';
const WITHOUT_PRICES: Record<Price, null> & { byGroup: false } = { byGroup: false,  rate: null, helperRate: null, travelRate: null, monthlyPrice: null, fixedPrice: null };

/** Projects with what an hour costs the customer. Only for admins: listProjects() leaves the rate out, it reaches everybody's screens. */
export async function ratedProjects(db: DbClient, orgId: string): Promise<RatedProject[]> {
  const { rows } = await db.query<ProjectRow & Record<'hourly_rate' | 'helper_rate' | 'travel_rate' | 'monthly_price' | 'fixed_price', string | null> & Record<'planned_minutes' | 'budget_minutes' | 'prior_minutes', number | null> & { by_group: boolean }>(`select * from zt_projects where org_id = $1 order by code`, [orgId]);
  const euros = (x: string | null) => (x === null ? null : Number(x));
  return rows.map(({ hourly_rate, helper_rate, travel_rate, monthly_price, fixed_price, planned_minutes, budget_minutes, prior_minutes, by_group, ...p }) => ({ ...p, byGroup: by_group, rate: euros(hourly_rate), helperRate: euros(helper_rate), travelRate: euros(travel_rate), monthlyPrice: euros(monthly_price), fixedPrice: euros(fixed_price), plannedMinutes: planned_minutes, budgetMinutes: budget_minutes, priorMinutes: prior_minutes }));
}

/** What the app adds to notes, taken off again. */
export const ownNote = (note: string | null): string =>
  (note ?? '')
    .replace(/(^| · )Ende eingetragen von [^]*$/, '')
    .replace(/^wie geplant( \(automatisch\))?$/, '')
    .replace(/^Plan( \(automatisch\))?: /, '')
    .trim();

type Month = Pick<PeriodRow, 'user_id' | 'year' | 'month' | 'status'> & { rounding: number | null };
/** Status of the months of a span, and the minutes of a booking as its month counts them: closed and reopened ones round as they did then. */
async function monthsOf(db: DbClient, org: OrgRow, from: ISODate, to: ISODate) {
  const { rows } = await db.query<Month>(`select user_id, year, month, status, (coalesce(snapshot, terms)->'rules'->>'roundingMinutes')::int as rounding from zt_periods where org_id = $1 and make_date(year, month, 1) between date_trunc('month', $2::date) and $3::date`, [org.id, from, to]);
  const rules = orgRules(org);
  const months = new Map(rows.map((p) => [`${p.user_id} ${p.year}-${String(p.month).padStart(2, '0')}`, p]));
  const monthOf = (e: EntryRow) => months.get(`${e.user_id} ${e.date.slice(0, 7)}`);
  return {
    status: (e: EntryRow) => monthOf(e)?.status,
    minutes: (e: EntryRow) => entryNetMinutes(toEntry(e), { ...rules, roundingMinutes: (monthOf(e)?.rounding ?? rules.roundingMinutes) as typeof rules.roundingMinutes }),
  };
}

export interface Labor {
  /** euros, without those nobody has entered a rate for */
  cost: number;
  /** minutes of people without a rate: the cost is higher than it looks */
  unrated: number;
  without: Array<{ id: string; name: string }>;
}
/** What the people of these hours cost the company, by the rates as they are now. Pay-like data, only for admins: it is never part of a report. */
function laborOf(minutes: Map<string, number>, people: Map<string, { name: string; rate: number | null }>): Labor {
  const out: Labor = { cost: 0, unrated: 0, without: [] };
  for (const [id, n] of minutes) {
    const { name, rate } = people.get(id) ?? { name: 'Unbekannt', rate: null };
    if (rate !== null) out.cost = Math.round((out.cost + amountOf(n, rate)) * 100) / 100;
    else if (n > 0) {
      out.unrated += n;
      out.without.push({ id, name });
    }
  }
  return out;
}
const ratesOf = async (db: DbClient, orgId: string) => {
  const groups = await groupsOf(db, orgId);
  return new Map((await db.query<Pick<UserRow, 'id' | 'name' | 'employment'>>(`select id, name, employment from zt_users where org_id = $1`, [orgId])).rows.map((u) => [u.id, { name: u.name, rate: hourlyRate(u), helper: !!u.employment?.helper, group: groups.get(u.id) ?? null }]));
};

export async function projectLabor(db: DbClient, orgId: string, lines: Array<Pick<ReportLine, 'userId' | 'minutes'>>): Promise<Labor> {
  const minutes = new Map<string, number>();
  for (const l of lines) minutes.set(l.userId, (minutes.get(l.userId) ?? 0) + l.minutes);
  const { without, ...sums } = laborOf(minutes, await ratesOf(db, orgId));
  return { ...sums, without: without.sort((a, b) => a.name.localeCompare(b.name, 'de')) };
}

export type ProjectTotal = Pick<Labor, 'cost' | 'unrated'> & { minutes: number; /** What the customer pays for them, when the rates were given and the project has one. */ billed?: number | null };
/** Hours and labour cost of each project in a span, by its id or NO_PROJECT; standby is no work on a project. `only`: of these people. */
export async function projectTotals(db: DbClient, org: OrgRow, from: ISODate, to: ISODate, only?: Set<string>, rated?: RatedProject[]): Promise<Record<string, ProjectTotal>> {
  const { minutes } = await monthsOf(db, org, from, to);
  const perProject = new Map<string, Map<string, number>>();
  const lines = new Map<string, Billable[]>();
  const rates = await ratesOf(db, org.id);
  for (const e of await listOrgEntries(db, org.id, from, to)) {
    if (e.type === 'oncall' || (only && !only.has(e.user_id))) continue;
    const key = e.project_id ?? NO_PROJECT;
    const people = perProject.get(key) ?? perProject.set(key, new Map()).get(key)!;
    people.set(e.user_id, (people.get(e.user_id) ?? 0) + minutes(e));
    if (rated) (lines.get(key) ?? lines.set(key, []).get(key)!).push({ type: e.type, minutes: minutes(e), helper: !!rates.get(e.user_id)?.helper, group: rates.get(e.user_id)?.group ?? null });
  }
  return Object.fromEntries([...perProject].map(([key, people]) => {
    const { cost, unrated } = laborOf(people, rates);
    const project = rated?.find((p) => p.id === key);
    return [key, { minutes: [...people.values()].reduce((a, n) => a + n, 0), cost, unrated, ...(rated ? { billed: project ? (billOf(project, lines.get(key) ?? [], from, to)?.amount ?? null) : null } : {}) }];
  }));
}

/** How much of the time goes on projects a customer pays for, by month. Only who worked on one that month counts, or the office would blur it; never by person, that would be watching people. */
export async function billableMonths(db: DbClient, org: OrgRow, from: ISODate, to: ISODate, projects: Array<Pick<RatedProject, 'id' | 'billable'>>): Promise<Array<{ month: string; billable: number; total: number }>> {
  const paid = new Set(projects.filter((p) => p.billable).map((p) => p.id));
  if (!paid.size) return [];
  const { minutes } = await monthsOf(db, org, from, to);
  const months = new Map<string, Map<string, { billable: number; total: number }>>();
  for (const e of await listOrgEntries(db, org.id, from, to)) {
    if (e.type === 'oncall') continue;
    const people = months.get(e.date.slice(0, 7)) ?? months.set(e.date.slice(0, 7), new Map()).get(e.date.slice(0, 7))!;
    const sum = people.get(e.user_id) ?? people.set(e.user_id, { billable: 0, total: 0 }).get(e.user_id)!;
    const n = minutes(e);
    sum.total += n;
    if (e.project_id && paid.has(e.project_id)) sum.billable += n;
  }
  return [...months].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([month, people]) => {
    const on = [...people.values()].filter((x) => x.billable > 0);
    return on.length ? [{ month, billable: on.reduce((n, x) => n + x.billable, 0), total: on.reduce((n, x) => n + x.total, 0) }] : [];
  });
}

export type Progress = Pick<Labor, 'cost' | 'unrated'> & { minutes: number; prior: number; budget: number | null; fixedPrice: number | null };
/** From the first booking on: how far the projects are that have hours or a fee for the whole of them, by everybody who works there. */
export async function projectProgress(db: DbClient, org: OrgRow, projects: RatedProject[]): Promise<Record<string, Progress>> {
  const whole = projects.filter((p) => p.budgetMinutes || p.fixedPrice !== null);
  if (!whole.length) return {};
  const entries = await listProjectEntries(db, org.id, whole.map((p) => p.id));
  const { minutes } = entries.length ? await monthsOf(db, org, entries[0].date, entries.at(-1)!.date) : { minutes: () => 0 };
  const rates = await ratesOf(db, org.id);
  return Object.fromEntries(whole.map((p) => {
    const people = new Map<string, number>();
    for (const e of entries) if (e.project_id === p.id) people.set(e.user_id, (people.get(e.user_id) ?? 0) + minutes(e));
    const { cost, unrated } = laborOf(people, rates);
    return [p.id, { minutes: [...people.values()].reduce((a, n) => a + n, 0), prior: p.priorMinutes ?? 0, budget: p.budgetMinutes || null, cost, unrated, fixedPrice: p.fixedPrice }];
  }));
}
/** How much of the hours for the whole project is used and what is left, null without any. */
export const usedOf = (g: Progress | undefined): { done: number; left: number; share: number; used: string } | null => {
  if (!g?.budget) return null;
  const done = g.minutes + g.prior;
  return { done, left: g.budget - done, share: done / g.budget, used: budgetPercent(done, g.budget) };
};
/** From here on somebody should talk to the customer. */
export const TIGHT = 0.8;
/** Running projects whose hours are nearly used up or gone, the worst first. */
export const tightBudgets = (projects: Array<Pick<RatedProject, 'id' | 'name' | 'active'>>, progress: Record<string, Progress>): Array<{ id: string; name: string; used: string; left: number }> =>
  projects
    .flatMap(({ id, name, active }) => ((u) => (active && u && u.share >= TIGHT ? [{ id, name, ...u }] : []))(usedOf(progress[id])))
    .sort((a, b) => b.share - a.share)
    .map(({ id, name, used, left }) => ({ id, name, used, left }));

/** Projects of a finished month to look at: where more was lost comes first, then where more hours were needed than worked out. */
export const costlyProjects = (projects: RatedProject[], totals: Record<string, ProjectTotal>): Array<{ id: string; name: string; beyond: number; loss: number }> =>
  projects
    .flatMap((p) => {
      const t = totals[p.id];
      if (!t) return [];
      const over = p.plannedMinutes ? t.minutes - p.plannedMinutes : 0;
      const beyond = over >= 15 ? over : 0;
      const gap = t.billed != null ? Math.round((t.cost - t.billed) * 100) / 100 : 0;
      const loss = gap >= 1 ? gap : 0;
      return beyond || loss ? [{ id: p.id, name: p.name, beyond, loss }] : [];
    })
    .sort((a, b) => b.loss - a.loss || b.beyond - a.beyond);

/** Bookings of one project, or of none, as they are now. `only`: of these people, for somebody who leads a team. */
export async function projectReport(db: DbClient, org: OrgRow, projectId: string | null, from: ISODate, to: ISODate, travel = true, only?: Set<string>): Promise<ProjectReport> {
  const [onProject, users, { status, minutes }, timers] = [
    (await listOrgEntries(db, org.id, from, to)).filter((e) => e.project_id === projectId && e.type !== 'oncall' && (travel || !isTravel(e.type))),
    await db.query<{ id: string; name: string; gone: boolean; helper: boolean }>(`select id, name, deleted_at is not null as gone, coalesce(employment->>'helper' = 'true', false) as helper from zt_users where org_id = $1`, [org.id]),
    await monthsOf(db, org, from, to),
    await db.query<{ n: number }>(`select count(*)::int as n from zt_timers where org_id = $1 and project_id is not distinct from $2 and type <> 'oncall' and (started_at at time zone $3)::date between $4 and $5 and ($6::uuid[] is null or user_id = any($6))`, [org.id, projectId, org.time_zone, from, to, only ? [...only] : null]),
  ];
  const entries = only ? onProject.filter((e) => only.has(e.user_id)) : onProject;
  const nameOf = new Map(users.rows.map((u) => [u.id, u.name]));
  const gone = new Set(users.rows.flatMap((u) => (u.gone ? [u.id] : [])));
  const groups = await groupsOf(db, org.id);
  const helpers = new Set(users.rows.flatMap((u) => (u.helper ? [u.id] : [])));
  const done = entries.filter((e) => e.duration_minutes !== null || (e.start_at && e.end_at));
  const lines = done
    .map((e): ReportLine => ({ id: e.id, date: e.date, userId: e.user_id, name: nameOf.get(e.user_id) ?? 'Unbekannt', type: e.type, location: e.location, start: e.start_at, end: e.end_at, minutes: minutes(e), pause: e.start_at && e.end_at ? e.break_minutes : 0, helper: helpers.has(e.user_id), group: groups.get(e.user_id) ?? null, note: e.note, done: ownNote(e.note), gone: gone.has(e.user_id), locked: isLockedStatus(status(e)) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, 'de') || (a.start ?? '').localeCompare(b.start ?? ''));
  const people = new Map<string, { name: string; minutes: number }>();
  for (const l of lines) people.set(l.userId, { name: l.name, minutes: (people.get(l.userId)?.minutes ?? 0) + l.minutes });
  const open = new Map<string, { name: string; year: number; month: number }>();
  for (const e of done) if (!isFrozenStatus(status(e))) open.set(`${e.user_id} ${e.date.slice(0, 7)}`, { name: nameOf.get(e.user_id) ?? 'Unbekannt', year: Number(e.date.slice(0, 4)), month: Number(e.date.slice(5, 7)) });
  const sum = (of: (type: EntryType) => boolean) => lines.reduce((n, l) => n + (of(l.type) ? l.minutes : 0), 0);
  return { lines, people: [...people.values()].sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name, 'de')), work: sum((type) => type === 'work'), travel: sum(isTravel), running: timers.rows[0].n + entries.length - done.length, others: entries.length < onProject.length, open: [...open.values()].sort((a, b) => a.year - b.year || a.month - b.month || a.name.localeCompare(b.name, 'de')) };
}

/** Euros at an hourly rate, from the hours with two decimals as they stand on the paper: whoever checks it gets the same. */
export const amountOf = (minutes: number, rate: number): number => Math.round((Math.round(hoursDecimal(minutes) * 100) * Math.round(rate * 100)) / 100) / 100;

type Billable = Pick<ReportLine, 'type' | 'minutes' | 'helper'> & Partial<Pick<ReportLine, 'group'>>;
export interface Bill {
  /** Hours with the same rate; one only when the project has a single rate for all of them. */
  parts: Array<{ label: string; minutes: number; rate: number; amount: number; /** The rate is the price of a month, for so many of them. */ months?: number }>;
  amount: number;
}
/** How many whole months a span is, 0 when it begins or ends within one. */
export const wholeMonths = (from: ISODate, to: ISODate): number =>
  from.endsWith('-01') && addDays(to, 1).endsWith('-01') ? (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1 : 0;

/** The way has a price of its own. */
const ownWay = (p: { travelRate: number | null }, l: Pick<Billable, 'type'>) => isTravel(l.type) && p.travelRate !== null;
/** Who keeps a project with rates by group from having an amount, by name. */
export const groupless = (p: Pick<RatedProject, 'byGroup' | 'travelRate'>, lines: ReportLine[]): string[] =>
  p.byGroup ? [...new Set(lines.flatMap((l) => (!l.group && l.minutes > 0 && !ownWay(p, l) ? [l.name] : [])))].sort((a, b) => a.localeCompare(b, 'de')) : [];

/** What the customer pays, null for a project without a price, and for a price of the month in a span that is none. The parts add up to the amount as they are printed. */
export function billOf(p: Pick<RatedProject, 'rate' | 'helperRate' | 'travelRate' | 'monthlyPrice'> & { byGroup?: boolean }, lines: Billable[], from: ISODate, to: ISODate): Bill | null {
  if (p.monthlyPrice !== null) {
    const months = wholeMonths(from, to);
    const amount = Math.round(months * p.monthlyPrice * 100) / 100;
    return months ? { parts: [{ label: months === 1 ? 'Pauschale' : `Pauschale für ${months} Monate`, minutes: lines.reduce((n, l) => n + l.minutes, 0), rate: p.monthlyPrice, amount, months }], amount } : null;
  }
  const sum = (all: Array<{ label: string; minutes: number; rate: number }>): Bill => {
    const parts = all.filter((x) => x.minutes > 0).map((x) => ({ ...x, amount: amountOf(x.minutes, x.rate) }));
    return { parts, amount: Math.round(parts.reduce((n, x) => n + x.amount, 0) * 100) / 100 };
  };
  if (p.byGroup) {
    const [onTheWay, others] = [lines.filter((l) => ownWay(p, l)), lines.filter((l) => !ownWay(p, l))];
    // an amount without somebody's hours would be too low, and nobody would see it
    if (others.some((l) => !l.group && l.minutes > 0)) return null;
    const groups = [...new Map(others.flatMap((l) => (l.group ? [[l.group.id, l.group]] : []))).values()].sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name, 'de'));
    return sum([...groups.map((g) => ({ label: g.name, rate: g.rate, minutes: others.reduce((n, l) => n + (l.group?.id === g.id ? l.minutes : 0), 0) })), { label: 'Reisezeit', rate: p.travelRate ?? 0, minutes: onTheWay.reduce((n, l) => n + l.minutes, 0) }]);
  }
  // a fee for the whole project is billed as agreed and not from the hours
  if (p.rate === null) return null;
  const sums = { work: 0, helper: 0, travel: 0 };
  for (const l of lines) sums[ownWay(p, l) ? 'travel' : l.helper && p.helperRate !== null ? 'helper' : 'work'] += l.minutes;
  return sum([
    { label: 'Arbeit', minutes: sums.work, rate: p.rate },
    { label: 'Lehrlinge und Hilfskräfte', minutes: sums.helper, rate: p.helperRate ?? p.rate },
    { label: 'Reisezeit', minutes: sums.travel, rate: p.travelRate ?? p.rate },
  ]);
}

/** What is left of it after the labour; nothing to say yet while hours have no cost rate or the month of a fixed price is not over. */
export const leftOf = (bill: Bill | null, labor: { cost: number; unrated: number }, to: ISODate, today: ISODate): number | null =>
  bill && !labor.unrated && !(bill.parts.some((x) => x.months) && to >= today) ? bill.amount - labor.cost : null;

export const assignSchema = z.object({ projectId: z.string().uuid().nullable(), entryIds: z.array(z.string().uuid()).min(1).max(200) });

/** Puts bookings on another project; those of months that were handed in or closed stay and are counted. */
export async function assignEntries(db: DbClient, s: Session, actor: AuditActor, { projectId, entryIds }: z.infer<typeof assignSchema>): Promise<{ changed: number; kept: number }> {
  await assertProject(db, s.org.id, projectId);
  let changed = 0;
  let kept = 0;
  for (const id of new Set(entryIds)) {
    try {
      if (await moveToProject(db, s, actor, id, projectId)) changed++;
    } catch (e) {
      // closed since the page was opened, or deleted
      if (!(e instanceof ApiError) || ![404, 409].includes(e.status)) throw e;
      kept++;
    }
  }
  return { changed, kept };
}
