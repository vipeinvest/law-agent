/**
 * Labour costs of a span of days, plan against what was worked, by department (pure functions, no I/O).
 * Up to yesterday the bookings count, from today on the plan: together they say where the span will end.
 */
import { budgetStatus, cents, sumOfBudgets } from './budget';
import type { ISODate } from './types';

export interface CostPerson {
  id: string;
  name: string;
  departmentId: string | null;
  /** Under which the minutes of this person stand, when they worked for several departments; the id otherwise. */
  key?: string;
  /** EUR per hour including employer on-costs; 0 is a rate, too (unpaid owner) */
  rate: number | null;
  /** no longer in the list of people */
  gone?: boolean;
}
export interface CostDepartment {
  id: string;
  name: string;
  costCenter: string | null;
  /** EUR per week */
  weeklyBudget: number | null;
}
/** Minutes by person and day. */
export type MinutesByDay = Map<string, Map<ISODate, number>>;

export interface Figure {
  minutes: number;
  cost: number;
  /** the part of `cost` that is surcharges for the time of the work */
  surcharge: number;
}
export interface CostFigures {
  /** the plan of the whole span */
  plan: Figure;
  /** the plan up to yesterday, to hold against `actual` */
  planned: Figure;
  /** what was worked up to yesterday */
  actual: Figure;
  /** worked up to yesterday, planned from today on */
  forecast: Figure;
  /** the part of `actual` on days on which the person had no shift */
  unplanned: Figure;
  /** minutes of past shifts that nobody booked */
  unbooked: number;
  /** minutes of shifts on approved days off; they are in no other figure */
  away: number;
  /** last day from today on with a shift */
  plannedUntil: ISODate | null;
}
export interface PersonCosts extends CostFigures {
  id: string;
  name: string;
  /** false: no cost rate, so the hours count but no euros */
  rated: boolean;
}
export interface CostRow extends CostFigures {
  /** null = people without a department */
  department: CostDepartment | null;
  people: PersonCosts[];
  budget: number | null;
  status: ReturnType<typeof budgetStatus>;
}
export interface CostReport {
  rows: CostRow[];
  total: Omit<CostRow, 'department' | 'people'>;
  /** people with hours but without a cost rate */
  unrated: Array<{ id: string; name: string; gone: boolean }>;
}

const figure = (): Figure => ({ minutes: 0, cost: 0, surcharge: 0 });
const figures = (): CostFigures => ({ plan: figure(), planned: figure(), actual: figure(), forecast: figure(), unplanned: figure(), unbooked: 0, away: 0, plannedUntil: null });
const KEYS = ['plan', 'planned', 'actual', 'forecast', 'unplanned'] as const;

function sum(list: CostFigures[]): CostFigures {
  const out = figures();
  for (const f of list) {
    for (const k of KEYS) {
      out[k].minutes += f[k].minutes;
      out[k].cost = cents(out[k].cost + f[k].cost);
      out[k].surcharge = cents(out[k].surcharge + f[k].surcharge);
    }
    out.unbooked += f.unbooked;
    out.away += f.away;
    if (f.plannedUntil && f.plannedUntil > (out.plannedUntil ?? '')) out.plannedUntil = f.plannedUntil;
  }
  return out;
}

/** The share of a weekly budget that falls on this many days. */
export const budgetFor = (weekly: number | null, days: number): number | null => (weekly ? cents((weekly * days) / 7) : null);

export interface CostInput {
  people: CostPerson[];
  departments: CostDepartment[];
  /** shifts that count */
  plan: MinutesByDay;
  worked: MinutesByDay;
  /** what surcharges add to both, as minutes at the normal rate */
  extra?: { plan: MinutesByDay; worked: MinutesByDay };
  /** past shifts without a booking */
  unbooked: MinutesByDay;
  /** shifts on approved days off */
  away: MinutesByDay;
  /** person and day (`dayKey`) of work from before today that is still going on: there the plan counts */
  running: Set<string>;
  days: ISODate[];
  today: ISODate;
  /** budget of the whole company, EUR per week */
  weeklyBudget: number | null;
}
export const dayKey = (id: string, date: ISODate) => `${id} ${date}`;

export function costReport(input: CostInput): CostReport {
  const { departments, days, today } = input;
  const people: Array<PersonCosts & { departmentId: string | null; gone: boolean }> = [];
  // a day with a shift for one department is none without a shift for another
  const withShift = new Set(input.people.flatMap((p) => Array.from(input.plan.get(p.key ?? p.id) ?? [], ([d, n]) => (n ? dayKey(p.id, d) : ''))));
  for (const p of input.people) {
    const f = figures();
    const key = p.key ?? p.id;
    const more = { plan: 0, planned: 0, actual: 0, forecast: 0, unplanned: 0 };
    for (const d of days) {
      const planned = input.plan.get(key)?.get(d) ?? 0;
      const worked = input.worked.get(key)?.get(d) ?? 0;
      const extra = { plan: input.extra?.plan.get(key)?.get(d) ?? 0, worked: input.extra?.worked.get(key)?.get(d) ?? 0 };
      more.plan += extra.plan;
      f.plan.minutes += planned;
      f.away += input.away.get(key)?.get(d) ?? 0;
      if (planned && d >= today) f.plannedUntil = d;
      if (d < today && !input.running.has(dayKey(key, d))) {
        f.planned.minutes += planned;
        f.actual.minutes += worked;
        f.forecast.minutes += worked;
        more.planned += extra.plan;
        more.actual += extra.worked;
        more.forecast += extra.worked;
        f.unbooked += input.unbooked.get(key)?.get(d) ?? 0;
        if (!withShift.has(dayKey(p.id, d))) {
          f.unplanned.minutes += worked;
          more.unplanned += extra.worked;
        }
      } else {
        f.forecast.minutes += Math.max(planned, worked);
        more.forecast += worked > planned ? extra.worked : extra.plan;
      }
    }
    if (!f.plan.minutes && !f.forecast.minutes && !f.away) continue;
    const rated = p.rate !== null;
    if (rated)
      for (const k of KEYS) {
        f[k].cost = cents(((f[k].minutes + more[k]) / 60) * p.rate!);
        f[k].surcharge = cents((more[k] / 60) * p.rate!);
      }
    people.push({ ...f, id: p.id, name: p.name, gone: !!p.gone, rated, departmentId: departments.some((x) => x.id === p.departmentId) ? p.departmentId : null });
  }
  const row = (department: CostDepartment | null): CostRow => {
    const own = people.filter((p) => p.departmentId === (department?.id ?? null)).map(({ departmentId: _, gone: _gone, ...p }) => p);
    const f = sum(own);
    const budget = budgetFor(department?.weeklyBudget ?? null, days.length);
    return { ...f, department, people: own, budget, status: budgetStatus(f.forecast.cost, budget) };
  };
  const rows = departments.map(row);
  const rest = row(null);
  if (rest.people.length) rows.push(rest);
  const all = sum(people);
  const budget = budgetFor(input.weeklyBudget ?? sumOfBudgets(departments, people.map((p) => p.departmentId)), days.length);
  return { rows, total: { ...all, budget, status: budgetStatus(all.forecast.cost, budget) }, unrated: people.filter((p, i) => !p.rated && (p.plan.minutes || p.forecast.minutes) && people.findIndex((x) => x.id === p.id && (x.plan.minutes || x.forecast.minutes)) === i).map(({ id, name, gone }) => ({ id, name, gone })) };
}

/** An amount as people type it here: "1500", "1.500", "1.500,50" or "1500.5"; null when it is none. */
export function parseEuro(text: string): number | null {
  const t = text.replace(/[\s€]|EUR/gi, '');
  if (!/^\d+([.,]\d+)*$/.test(t)) return null;
  const plain = t.includes(',') ? (/^(\d+|\d{1,3}(\.\d{3})+),\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : null) : /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : /^\d+(\.\d{1,2})?$/.test(t) ? t : null;
  return plain === null ? null : Number(plain);
}
