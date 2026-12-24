import 'server-only';
import type { DbClient } from '@/db/client';
import type { DayResult, Employment, OrgRules, PeriodSummary, Violation } from '@/domain/types';
import type { OrgRow, UserRow } from './org';
import type { ProjectRow } from './repo';

export type FrozenProject = Pick<ProjectRow, 'id' | 'code' | 'name' | 'customer' | 'cost_center' | 'color' | 'billable'>;

/** One figure of a month approved before snapshots existed that a recalculation today would show differently. */
export interface SnapshotDifference {
  field: string;
  label: string;
  unit: 'min' | 'days';
  stored: number;
  recalculated: number;
}

/** Everything needed to show and export an approved month without looking at current master data. */
export interface PeriodSnapshot {
  version: 1;
  /** 'approval' = taken while approving; 'backfill' = added later to a month approved before snapshots existed. */
  origin: 'approval' | 'backfill';
  frozenAt: string;
  org: Pick<OrgRow, 'name' | 'legal_name' | 'address' | 'uid_number'>;
  user: Pick<UserRow, 'name' | 'email' | 'personnel_no'>;
  employment: Employment;
  rules: OrgRules;
  projects: FrozenProject[];
  submitterName: string | null;
  approverName: string | null;
  /** The records were changed between the employee's confirmation and the approval. */
  changedAfterSubmission: boolean;
  /** Months before this one that were not closed at approval, with the minutes they added to the opening balance ("2026-09" → -600). */
  openMonths: Record<string, number>;
  summary: PeriodSummary;
  differences?: SnapshotDifference[];
}

export async function getSnapshot(db: DbClient, periodId: string): Promise<PeriodSnapshot | null> {
  const { rows } = await db.query<{ snapshot: PeriodSnapshot | null }>(`select snapshot from zt_periods where id = $1`, [periodId]);
  return rows[0]?.snapshot ?? null;
}

export function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function frozenProjects(projects: ProjectRow[], summary: PeriodSummary): FrozenProject[] {
  const used = new Set([...Object.keys(summary.byProject), ...summary.days.flatMap((d) => d.entries.map((e) => e.projectId ?? ''))]);
  return projects.filter((p) => used.has(p.id)).map((p) => ({ id: p.id, code: p.code, name: p.name, customer: p.customer, cost_center: p.cost_center, color: p.color, billable: p.billable }));
}

/** Contract data without the cost rate: that one is visible to admins only and no part of the time record. */
export function frozenEmployment(e: Employment): Employment {
  const out = { ...e };
  delete out.hourlyCost;
  return out;
}

/** The stored month of a former employee without anything that identifies the person; the figures stay. */
export function anonymizeSnapshot(s: PeriodSnapshot, user: PeriodSnapshot['user']): PeriodSnapshot {
  return {
    ...s,
    user,
    submitterName: null,
    summary: { ...s.summary, days: s.summary.days.map((d) => ({ ...d, entries: d.entries.map((e) => ({ ...e, note: null })) })) },
  };
}

const TOTALS = [
  'targetMinutes',
  'workedMinutes',
  'travelMinutes',
  'oncallMinutes',
  'creditMinutes',
  'timeCompMinutes',
  'overtimeMinutes',
  'overtime50Minutes',
  'overtime100Minutes',
  'mehrarbeitMinutes',
  'nightMinutes',
  'sundayMinutes',
  'holidayMinutes',
  'holidayDays',
  'remoteOnlyDays',
  'workedDays',
  'oncallDays',
  'errorCount',
  'warnCount',
] as const;

interface CompactDay {
  date: string;
  target: number;
  worked: number;
  breaks: number;
  credit: number;
  timeComp: number;
  absence: DayResult['absenceType'] | null;
  holiday: string | null;
  first: string | null;
  last: string | null;
}

const compactDay = (d: DayResult): CompactDay => ({ date: d.date, target: d.targetMinutes, worked: d.workedMinutes, breaks: d.breakMinutes, credit: d.creditMinutes, timeComp: d.timeCompMinutes, absence: d.absenceType ?? null, holiday: d.holidayName ?? null, first: d.firstStart, last: d.lastEnd });

/** Key figures per month and day for zt_periods.summary: lists, and what the employee confirmed when submitting. */
export function compactSummary(s: PeriodSummary): Record<string, unknown> {
  return {
    ...Object.fromEntries(TOTALS.map((k) => [k, s[k]])),
    absenceDays: s.absenceDays,
    byProject: s.byProject,
    byLocation: s.byLocation,
    violations: s.violations.map((v) => ({ code: v.code, severity: v.severity, date: v.date, message: v.message })),
    days: s.days.map(compactDay),
  };
}

/** True when the days differ from the ones stored at submission. */
export function recordsChanged(stored: Record<string, unknown>, current: PeriodSummary): boolean {
  const before = stored.days as CompactDay[] | undefined;
  if (!Array.isArray(before)) return false; // nothing stored to compare with
  const now = new Map(current.days.map((d) => [d.date, compactDay(d)]));
  const same = before.every((d) => {
    const n = now.get(d.date);
    return !!n && (Object.keys(d) as Array<keyof CompactDay>).every((k) => (d[k] ?? null) === (n[k] ?? null));
  });
  return !same || !sameNumbers(stored.byProject as Record<string, number> | undefined, current.byProject);
}

function sameNumbers(a: Record<string, number> | undefined, b: Record<string, number>): boolean {
  if (!a) return true;
  return Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).every((k) => (a[k] ?? 0) === (b[k] ?? 0));
}

const WEEKLY_CODES = new Set<string>(['WEEKLY_MAX_EXCEEDED', 'AVG_17W_EXCEEDED', 'WEEKEND_REST_SHORT']);

/**
 * Figures of a month that was approved before snapshots existed: whatever was stored at approval stays,
 * the recalculated month only fills in what was not stored then (bookings, weeks, legal references).
 */
export function restoreSummary(stored: Record<string, unknown>, live: PeriodSummary, balanceStart: number, balanceEnd: number): PeriodSummary {
  const out: PeriodSummary = { ...live, balanceStartMinutes: balanceStart, balanceEndMinutes: balanceEnd };
  for (const k of TOTALS) if (typeof stored[k] === 'number') out[k] = stored[k];
  if (stored.absenceDays) out.absenceDays = { ...live.absenceDays, ...(stored.absenceDays as PeriodSummary['absenceDays']) };
  if (stored.byProject) out.byProject = stored.byProject as PeriodSummary['byProject'];
  if (stored.byLocation) out.byLocation = stored.byLocation as PeriodSummary['byLocation'];
  if (Array.isArray(stored.violations)) {
    const refs = new Map(live.violations.map((v) => [v.code, v.legalRef]));
    out.violations = (stored.violations as Violation[]).map((v) => live.violations.find((l) => l.code === v.code && l.date === v.date && l.message === v.message) ?? { ...v, legalRef: v.legalRef ?? refs.get(v.code) ?? 'AZG/ARG' });
  }
  const days = new Map(((stored.days as CompactDay[] | undefined) ?? []).map((d) => [d.date, d]));
  out.days = live.days.map((d) => {
    const s = days.get(d.date);
    const violations = Array.isArray(stored.violations) ? out.violations.filter((v) => v.date === d.date && !WEEKLY_CODES.has(v.code)) : d.violations;
    if (!s) return { ...d, violations };
    return { ...d, violations, targetMinutes: s.target, workedMinutes: s.worked, breakMinutes: s.breaks, creditMinutes: s.credit, timeCompMinutes: s.timeComp, absenceType: s.absence ?? undefined, absencePortion: s.absence ? (d.absencePortion ?? 1) : undefined, holidayName: s.holiday ?? undefined, isHoliday: !!s.holiday, firstStart: s.first, lastEnd: s.last };
  });
  return out;
}

const COMPARED: Array<[keyof PeriodSummary & string, string, 'min' | 'days']> = [
  ['targetMinutes', 'Soll', 'min'],
  ['workedMinutes', 'Ist', 'min'],
  ['creditMinutes', 'Gutschriften', 'min'],
  ['overtimeMinutes', 'Überstunden', 'min'],
  ['mehrarbeitMinutes', 'Mehrarbeit', 'min'],
];

/** Compares the figures kept from the approval with a recalculation from today's data. */
export function snapshotDifferences(kept: PeriodSummary, live: PeriodSummary): SnapshotDifference[] {
  const out: SnapshotDifference[] = [];
  const add = (field: string, label: string, unit: 'min' | 'days', stored: number, recalculated: number) => {
    if (stored !== recalculated) out.push({ field, label, unit, stored, recalculated });
  };
  for (const [k, label, unit] of COMPARED) add(k, label, unit, kept[k] as number, live[k] as number);
  add('vacation', 'Urlaub', 'days', kept.absenceDays.vacation, live.absenceDays.vacation);
  add('sick', 'Krankenstand', 'days', kept.absenceDays.sick, live.absenceDays.sick);
  add('balanceChange', 'Saldo-Veränderung im Monat', 'min', kept.balanceEndMinutes - kept.balanceStartMinutes, live.balanceEndMinutes - live.balanceStartMinutes);
  return out;
}
