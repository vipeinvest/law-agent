import 'server-only';
import { breakKey } from '@/domain/breaks';
import { accountKey } from '@/domain/settlement';
import { createHash } from 'node:crypto';
import type { DbClient } from '@/db/client';
import { bareHoliday } from '@/domain/holidays';
import { withoutStays } from '@/domain/stays';
import { eachDay } from '@/domain/time';
import type { Absence, DayResult, Employment, OrgRules, PeriodSummary, TimeEntry, Violation } from '@/domain/types';
import { scrubPersonal } from './anonymise';
import type { AppliedCorrection } from './correction-store';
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

/** Contract and rules a month is calculated with. */
export interface PeriodTerms {
  employment: Employment;
  rules: OrgRules;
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
  /** Bookings or absences were changed between the employee's confirmation and the approval. */
  changedAfterSubmission: boolean;
  /** Target hours or credits came out differently at the approval because contract, roster or rules had changed. */
  recalculatedAfterSubmission: boolean;
  /** Months before this one that were not closed at approval, with the minutes they added to the opening balance ("2026-09" → -600). */
  openMonths: Record<string, number>;
  summary: PeriodSummary;
  differences?: SnapshotDifference[];
  /** Changes that were made on request after the month had been closed or submitted. */
  corrections?: AppliedCorrection[];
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

/** Contract data without the cost rate and what customers pay: these are for admins only and no part of the time record. */
export function frozenEmployment(e: Employment): Employment {
  const out = withoutStays(e);
  delete out.hourlyCost;
  delete out.helper;
  delete out.anyDepartment;
  return out;
}

/** The stored month of a former employee without anything that identifies the person; figures and labels stay. */
export function anonymizeSnapshot(snapshot: unknown, knownValues: string[]): unknown {
  const s = scrubPersonal(snapshot, knownValues);
  if (!s || typeof s !== 'object' || !('user' in s)) return s;
  const { summary } = s as PeriodSnapshot;
  const bookings = summary?.bookings?.map((b) => ({ ...b, reason: '' }));
  return { ...s, ...(bookings && { summary: { ...summary, bookings } }), user: { name: 'Ehemalige:r Mitarbeiter:in', email: '', personnel_no: null }, submitterName: null };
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
    account: accountKey(s),
    absenceDays: s.absenceDays,
    byProject: s.byProject,
    byLocation: s.byLocation,
    violations: s.violations.map((v) => ({ code: v.code, severity: v.severity, date: v.date, message: v.message })),
    days: s.days.map(compactDay),
  };
}

/**
 * Fingerprint of what the employee confirms: every booking with all its details and every day of an approved absence.
 * Kept in zt_periods.summary.records from the submission until the approval.
 */
export function recordsFingerprint(entries: TimeEntry[], absences: Absence[], from: string, to: string): string {
  const lines = [
    ...entries.filter((e) => e.date >= from && e.date <= to).map((e) => ['entry', e.date, e.startAt, e.endAt, e.breakMinutes, e.durationMinutes, e.type, e.location, e.projectId, e.note || null, ...(e.breaks?.length ? [breakKey(e.breaks)] : [])]),
    ...absences.filter((a) => a.status === 'approved').flatMap((a) => Array.from(eachDay(a.dateFrom < from ? from : a.dateFrom, a.dateTo > to ? to : a.dateTo)).map((d) => ['absence', d, a.type, a.minutes ? `${a.minutes} min` : a.portion, a.note || null])),
  ];
  return createHash('sha256').update(lines.map((l) => JSON.stringify(l)).sort().join('\n')).digest('hex');
}

/**
 * What changed between the submission and now: the records themselves (bookings, absences), or only what is
 * calculated from them because contract, roster or rules are different, or the week that began in the month before.
 * The balance brought forward is left out: it is no record of this month.
 */
export function changesSince(stored: Record<string, unknown>, current: PeriodSummary, fingerprint: string, freelance = false): { records: boolean; figures: boolean } {
  const days = Array.isArray(stored.days) ? (stored.days as CompactDay[]) : [];
  const now = new Map(current.days.map((d) => [d.date, compactDay(d)]));
  const pairs = days.map((d) => [d, now.get(d.date)] as const);
  const differs = (keys: Array<keyof CompactDay>) => ([d, n]: (typeof pairs)[number]) => !n || keys.some((k) => (k === 'holiday' ? bareHoliday(d[k]) !== bareHoliday(n[k]) : (d[k] ?? null) !== (n[k] ?? null))); // months handed in before the name said "half"
  // target hours never depend on bookings, and on absences only for unpaid leave; with a free contract they are what was worked
  const target = pairs.some((p) => p[0].absence !== 'unpaid' && p[1]?.absence !== 'unpaid' && differs(freelance ? ['holiday'] : ['target', 'holiday'])(p));
  if (typeof stored.records === 'string') {
    const records = stored.records !== fingerprint;
    // hours of a week belong to it as a whole: the end of the month before can turn hours of this one into overtime
    const overtime = (['overtimeMinutes', 'overtime50Minutes', 'overtime100Minutes', 'mehrarbeitMinutes'] as const).some((k) => typeof stored[k] === 'number' && stored[k] !== current[k]);
    return { records, figures: target || (!records && (overtime || (typeof stored.account === 'string' && stored.account !== accountKey(current)) || pairs.some(differs(Object.keys(days[0] ?? {}) as Array<keyof CompactDay>)) || !sameNumbers(stored.byProject as Record<string, number> | undefined, current.byProject))) };
  }
  // submitted before fingerprints existed: only the figures per day are known
  const sameTarget = pairs.filter((p) => !differs(['target', 'holiday'])(p));
  const records = pairs.some(differs(['worked', 'breaks', 'absence', 'first', 'last'])) || sameTarget.some(differs(['credit', 'timeComp'])) || !sameNumbers(stored.byProject as Record<string, number> | undefined, current.byProject);
  return { records, figures: target };
}

function sameNumbers(a: Record<string, number> | undefined, b: Record<string, number>): boolean {
  if (!a) return true;
  return Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).every((k) => (a[k] ?? 0) === (b[k] ?? 0));
}

/**
 * Contract and rules to go on with when an approved month is reopened. A month approved before snapshots existed has
 * no contract on record; the one added later only counts if it explains the approved target hours.
 */
export function termsOf(s: PeriodSnapshot): PeriodTerms | null {
  if (s.differences?.some((d) => d.field === 'targetMinutes')) return null;
  return { employment: s.employment, rules: s.rules };
}

const WEEKLY_CODES = new Set<string>(['WEEKLY_MAX_EXCEEDED', 'AVG_17W_EXCEEDED', 'WEEKEND_REST_SHORT', 'REPLACEMENT_REST', 'YOUTH_WEEKLY', 'YOUTH_WEEK_REST']);

/**
 * Figures of a month that was approved before snapshots existed: whatever was stored at approval stays,
 * the recalculated month only fills in what was not stored then (bookings, weeks, legal references).
 */
export function restoreSummary(stored: Record<string, unknown>, live: PeriodSummary, balanceStart: number, balanceEnd: number): PeriodSummary {
  const out: PeriodSummary = { ...live, balanceStartMinutes: balanceStart, balanceEndMinutes: balanceEnd };
  // nothing was settled then: overtime was reported and stayed in the account
  for (const k of ['settlement', 'bookings', 'allInOvertime', 'differenceMinutes', 'holidayPaidMinutes', 'rosterOverMinutes', 'rosterOverToDate', 'badWeatherMinutes'] as const) delete out[k];
  for (const k of TOTALS) if (typeof stored[k] === 'number') out[k] = stored[k];
  if (stored.absenceDays) out.absenceDays = { ...live.absenceDays, ...(stored.absenceDays as PeriodSummary['absenceDays']) };
  if (stored.byProject) out.byProject = stored.byProject as PeriodSummary['byProject'];
  if (stored.byLocation) out.byLocation = stored.byLocation as PeriodSummary['byLocation'];
  if (Array.isArray(stored.violations)) {
    const refs = new Map(live.violations.map((v) => [v.code, v.legalRef]));
    out.violations = (stored.violations as Violation[]).map((v) => live.violations.find((l) => l.code === v.code && l.date === v.date && l.message === v.message) ?? { ...v, legalRef: v.legalRef ?? refs.get(v.code) ?? 'AZG/ARG' });
  }
  const days = new Map(((stored.days as CompactDay[] | undefined) ?? []).map((d) => [d.date, d]));
  out.days = live.days.map(({ holidayPaidMinutes: _, ...d }) => {
    const s = days.get(d.date);
    const violations = Array.isArray(stored.violations) ? out.violations.filter((v) => v.date === d.date && !WEEKLY_CODES.has(v.code)) : d.violations;
    if (!s) return { ...d, violations };
    return { ...d, violations, targetMinutes: s.target, workedMinutes: s.worked, breakMinutes: s.breaks, creditMinutes: s.credit, timeCompMinutes: s.timeComp, absenceType: s.absence ?? undefined, absences: s.absence === d.absenceType ? d.absences : undefined, absencePortion: s.absence ? (d.absencePortion ?? 1) : undefined, holidayName: s.holiday ?? undefined, isHoliday: !!s.holiday, firstStart: s.first, lastEnd: s.last };
  });
  return out;
}

const COMPARED: Array<[keyof PeriodSummary & string, string, 'min' | 'days']> = [
  ['targetMinutes', 'Soll', 'min'],
  ['workedMinutes', 'Ist', 'min'],
  ['creditMinutes', 'Gutschriften', 'min'],
  ['holidayPaidMinutes', 'Feiertagsarbeit, ausbezahlt', 'min'],
  ['rosterOverMinutes', 'Im Dienstplan über den Vertrag hinaus', 'min'],
  ['overtimeMinutes', 'Überstunden', 'min'],
  ['mehrarbeitMinutes', 'Mehrarbeit', 'min'],
];

/** Compares the figures kept from the approval with a recalculation from today's data. */
export function snapshotDifferences(kept: PeriodSummary, live: PeriodSummary): SnapshotDifference[] {
  const out: SnapshotDifference[] = [];
  const add = (field: string, label: string, unit: 'min' | 'days', stored: number, recalculated: number) => {
    if (stored !== recalculated) out.push({ field, label, unit, stored, recalculated });
  };
  for (const [k, label, unit] of COMPARED) add(k, label, unit, (kept[k] as number | undefined) ?? 0, (live[k] as number | undefined) ?? 0);
  add('vacation', 'Urlaub', 'days', kept.absenceDays.vacation, live.absenceDays.vacation);
  add('sick', 'Krankenstand', 'days', kept.absenceDays.sick, live.absenceDays.sick);
  add('balanceChange', 'Saldo-Veränderung im Monat', 'min', kept.balanceEndMinutes - kept.balanceStartMinutes, live.balanceEndMinutes - live.balanceStartMinutes);
  return out;
}
