/**
 * Labour-cost budgeting for the roster (pure functions, no I/O).
 * Planned hours x hourly employer cost per person, compared with a weekly budget – visible while planning,
 * before the roster is published. Employees without a cost rate are counted in hours and listed as "uncosted".
 */
export interface PlanShiftLike {
  userId: string;
  date: string;
  start: string; // HH:MM local
  end: string; // HH:MM local (may be past midnight)
  breakMinutes: number;
  /** what surcharges add, as minutes at the normal rate */
  extra?: number;
}

export interface LaborPlanSummary {
  /** planned net minutes of all shifts */
  minutes: number;
  /** planned cost in EUR of all shifts that have a cost rate (2 decimals) */
  cost: number;
  /** the part of `cost` that is surcharges */
  surcharge: number;
  perUser: Record<string, { minutes: number; cost: number | null }>;
  /** user ids with planned shifts but without a cost rate – their hours are not in `cost` */
  uncosted: string[];
  budget: number | null;
  /** cost / budget (1 = exactly on budget); null without budget */
  utilization: number | null;
  /** budget - cost; negative = over budget; null without budget */
  remaining: number | null;
  status: 'none' | 'ok' | 'tight' | 'over';
}

export function shiftNetMinutes(s: Pick<PlanShiftLike, 'start' | 'end' | 'breakMinutes'>): number {
  const [sh, sm] = s.start.split(':').map(Number);
  const [eh, em] = s.end.split(':').map(Number);
  let gross = eh * 60 + em - (sh * 60 + sm);
  if (gross <= 0) gross += 1440;
  return Math.max(0, gross - (s.breakMinutes || 0));
}

export const cents = (eur: number) => Math.round(eur * 100) / 100;

/** How a cost stands to its budget; from `tightFrom` on it is "tight". */
export function budgetStatus(cost: number, budget: number | null, tightFrom = 0.9): LaborPlanSummary['status'] {
  return !budget ? 'none' : cost > budget ? 'over' : cost >= budget * tightFrom ? 'tight' : 'ok';
}

/** How much of a budget is used, never "100 %" when it is a little more or less. */
export function budgetPercent(cost: number, budget: number): string {
  const p = Math.round(cents(cost * 100) / budget);
  return cost > budget && p <= 100 ? 'über 100 %' : cost < budget && p >= 100 ? 'knapp 100 %' : `${p} %`;
}

/** Budgets of departments only add up to one for the company when every department at work has one. `atWork`: null = somebody without a department. */
export function sumOfBudgets(departments: Array<{ id: string; weeklyBudget: number | null }>, atWork: Array<string | null>): number | null {
  if (atWork.some((id) => !departments.find((d) => d.id === id)?.weeklyBudget)) return null;
  return cents(departments.reduce((s, d) => s + (d.weeklyBudget ?? 0), 0)) || null;
}

/** `hourlyCost`: EUR per hour including employer on-costs, per user id. `tightFrom`: utilization that counts as "tight". */
export function summarizeLaborPlan(shifts: PlanShiftLike[], hourlyCost: Record<string, number | null | undefined>, budget?: number | null, tightFrom = 0.9): LaborPlanSummary {
  const perUser: LaborPlanSummary['perUser'] = {};
  const extra: Record<string, number> = {};
  let minutes = 0;
  for (const s of shifts) {
    const m = shiftNetMinutes(s);
    minutes += m;
    extra[s.userId] = (extra[s.userId] ?? 0) + (s.extra ?? 0);
    const u = (perUser[s.userId] ??= { minutes: 0, cost: null });
    u.minutes += m;
  }
  let [cost, surcharge] = [0, 0];
  const uncosted: string[] = [];
  for (const [id, u] of Object.entries(perUser)) {
    const rate = hourlyCost[id];
    if (typeof rate === 'number' && rate >= 0) {
      u.cost = cents(((u.minutes + extra[id]) / 60) * rate);
      cost += u.cost;
      surcharge += (extra[id] / 60) * rate;
    } else if (u.minutes > 0) uncosted.push(id);
  }
  cost = cents(cost);
  const b = typeof budget === 'number' && budget > 0 ? budget : null;
  const utilization = b ? cost / b : null;
  return { minutes, cost, surcharge: cents(surcharge), perUser, uncosted, budget: b, utilization, remaining: b ? cents(b - cost) : null, status: budgetStatus(cost, b, tightFrom) };
}

/**
 * What shifts that nobody has yet will cost about: with the average rate of the people in their department, or of
 * everybody when it is for all or nobody there has a rate. People at no cost (0) do not lower it. Null without any rate.
 */
export function openShiftCost(open: Array<Omit<PlanShiftLike, 'userId'> & { departmentId: string | null }>, people: Array<{ id: string; departmentId: string | null }>, hourlyCost: Record<string, number | null | undefined>): { minutes: number; cost: number | null } {
  const average = (list: typeof people): number | null => {
    const rates = list.map((p) => hourlyCost[p.id]).filter((x): x is number => typeof x === 'number' && x > 0);
    return rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
  };
  const everybody = average(people);
  let [minutes, cost] = [0, 0];
  for (const s of open) {
    const m = shiftNetMinutes(s);
    minutes += m;
    cost += ((m + (s.extra ?? 0)) / 60) * ((s.departmentId && average(people.filter((p) => p.departmentId === s.departmentId))) || everybody || 0);
  }
  return { minutes, cost: everybody === null ? null : cents(cost) };
}

export interface AbsenceLike {
  userId: string;
  from: string; // ISO date
  to: string; // ISO date
  type: string;
  status: 'requested' | 'approved' | 'rejected';
  halfDay?: boolean;
}

/** The absence (approved first, then requested) that covers the given day for the user, if any. Rejected ones are ignored. */
export function absenceOn(absences: AbsenceLike[], userId: string, date: string): AbsenceLike | null {
  const hits = absences.filter((a) => a.userId === userId && a.status !== 'rejected' && a.from <= date && a.to >= date);
  return hits.find((a) => a.status === 'approved') ?? hits[0] ?? null;
}
