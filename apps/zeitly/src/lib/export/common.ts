import 'server-only';
import type { DbClient } from '@/db/client';
import type { Session } from '../auth';
import { fmtDateTime } from '../format';
import { evaluateUserMonth, type EvaluatedPeriod } from '../period';
import { visibleUsersBetween, type ProjectRow } from '../repo';
import { monthRange } from '@/domain/time';

/** One person's month as shown and exported; closed months carry the approved names, contract and project labels. */
export type EmployeeMonth = EvaluatedPeriod;

export interface OrgMonth {
  year: number;
  month: number;
  employees: EmployeeMonth[];
}

/** Evaluate all employees visible to the viewer for one month (time-recording roles only), including people who left since. */
export async function evaluateOrgMonth(db: DbClient, s: Session, year: number, month: number, userIds?: string[]): Promise<OrgMonth> {
  const { from, to } = monthRange(year, month);
  const users = (await visibleUsersBetween(db, s.user, from, to)).filter((u) => u.role !== 'payroll' && (!userIds || userIds.includes(u.id)));
  const employees: EmployeeMonth[] = [];
  for (const user of users) employees.push(await evaluateUserMonth(db, s.org, user, year, month));
  return { year, month, employees };
}

/** "24.12.2026, 08:00" – with "· durch Nina Hofer" when a manager submitted on the employee's behalf. */
export function submittedLabel(e: Pick<EvaluatedPeriod, 'period' | 'submission' | 'org'>): string | null {
  if (!e.period?.submitted_at) return null;
  const at = fmtDateTime(e.period.submitted_at, e.org.time_zone);
  return e.submission?.by === 'employer' ? `${at} · durch ${e.submission.name ?? 'Arbeitgeber'}` : at;
}

export function hoursDecimal(min: number): number {
  return Math.round((min / 60) * 100) / 100;
}

export function fileSafe(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function projectLabel(projects: ProjectRow[], id: string): string {
  if (id === 'none') return 'Ohne Projekt';
  const p = projects.find((x) => x.id === id);
  return p ? `${p.code} – ${p.name}` : 'Unbekannt';
}
