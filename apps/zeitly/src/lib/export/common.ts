import 'server-only';
import type { DbClient } from '@/db/client';
import type { Session } from '../auth';
import { together } from '../batch';
import { fmtDateTime } from '../format';
import { payItems, type PayItem } from '../pay-items';
import { evaluateUserMonth, monthDue, type EvaluatedPeriod } from '../period';
import { isLockedStatus, visibleUsersBetween, type ProjectRow } from '../repo';
import { monthRange } from '@/domain/time';
import { projectLabel as named } from '@/domain/project-label';
import { de, type Translate } from '@/i18n/core';

/** One person's month as shown and exported; closed months carry the approved names, contract and project labels. */
export type EmployeeMonth = EvaluatedPeriod;

export interface OrgMonth {
  year: number;
  month: number;
  employees: EmployeeMonth[];
  /** Bonuses, allowances and deductions, for those who may see amounts. */
  items?: PayItem[];
}

/** Evaluate all employees visible to the viewer for one month, including people who left or changed to payroll since. */
export async function evaluateOrgMonth(db: DbClient, s: Session, year: number, month: number, userIds?: string[]): Promise<OrgMonth> {
  const { from, to } = monthRange(year, month);
  const users = (await visibleUsersBetween(db, s.user, from, to)).filter((u) => !userIds || userIds.includes(u.id));
  return { year, month, employees: await together(db, users, (d, user) => evaluateUserMonth(d, s.org, user, year, month)) };
}

/** Whether payroll waits for this month: it is closed or being corrected, or the person had to record time in it. */
export const needsApproval = (e: EmployeeMonth): boolean => isLockedStatus(e.period?.status) || e.period?.status === 'reopened' || monthDue(e);

/**
 * The month as payroll gets it: without people who start later or left before. Somebody who records no time is in it
 * with approved absences, and nobody has to approve that.
 */
export async function payrollMonth(db: DbClient, s: Session, year: number, month: number, userIds?: string[]): Promise<OrgMonth> {
  const data = await evaluateOrgMonth(db, s, year, month, userIds);
  return { ...data, items: await payItems(db, s, year, month, userIds), employees: data.employees.filter((e) => needsApproval(e) || e.summary.days.some((d) => d.absenceType && d.date <= (e.employment.endDate ?? '9999'))) };
}

/** "24.12.2026, 08:00" – with "· durch Nina Hofer" when a manager submitted on the employee's behalf. */
export function submittedLabel(e: Pick<EvaluatedPeriod, 'period' | 'submission' | 'org'>, t: Translate = de): string | null {
  if (!e.period?.submitted_at) return null;
  const at = fmtDateTime(e.period.submitted_at, e.org.time_zone);
  return e.submission?.by === 'employer' ? `${at} · ${t('durch {name}', { name: e.submission.name ?? t('Arbeitgeber') })}` : at;
}

export function hoursDecimal(min: number): number {
  return Math.round((min / 60) * 100) / 100;
}

export function fileSafe(s: string): string {
  return s
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, ''); // Windows takes no dot at the end of a folder
}

export function projectLabel(projects: ProjectRow[], id: string): string {
  if (id === 'none') return 'Ohne Projekt';
  const p = projects.find((x) => x.id === id);
  return p ? named(p) : 'Unbekannt';
}
