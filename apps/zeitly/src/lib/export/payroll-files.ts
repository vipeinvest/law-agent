import 'server-only';
import type { DbClient } from '@/db/client';
import { importFile, storedFormat } from '@/domain/payroll-file';
import { toISODate } from '@/domain/time';
import type { Session } from '../auth';
import { casualWork } from '../casual';
import { extraHours, quarterOf } from '../extra-hours';
import { leavingIn } from '../leaving';
import { teleworkYear } from '../telework';
import type { OrgRow } from '../org';
import { latePayItems, openPayItems } from '../pay-items';
import { reducedSickPay } from '../sick-pay';
import { payrollCorrections, type CorrectedMonth, type ReportedPeriod } from '../payroll-report';
import { isFrozenStatus, visibleUsers } from '../repo';
import { fileSafe, needsApproval, payrollMonth, type OrgMonth } from './common';
import { buildCorrectionsCsv, buildPayrollCsv, buildPayrollXlsx, type PayrollExtras } from './payroll-xlsx';
import { absenceSpans } from './staff-changes';
import { wageRows } from './wages';

/** Name of a company for files and folders: never empty, and none that Windows keeps for itself. */
export function orgFileName(org: Pick<OrgRow, 'name' | 'slug'>): string {
  const name = fileSafe(org.name) || fileSafe(org.slug) || 'Firma';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `Firma_${name}` : name;
}
export const fileStem = (org: Pick<OrgRow, 'name' | 'slug'>, year: number, month: number) => `${orgFileName(org)}_${year}-${String(month).padStart(2, '0')}`;

/** Approvals behind the figures of a month and its corrections that payroll was not told yet. */
export function approvalsIn(data: OrgMonth, corrected: CorrectedMonth[]): ReportedPeriod[] {
  const all = new Map([...data.employees.flatMap((e) => (e.period?.status === 'approved' ? [[e.period.id, e.period.approved_at!] as const] : [])), ...corrected.map((m) => [m.id, m.approvedAt] as const)]);
  return [...all].map(([id, approvedAt]) => ({ id, approvedAt }));
}

/** What else payroll gets to know with a month, for everybody this session sees or for some people. */
export async function payrollExtras(db: DbClient, s: Session, data: OrgMonth, userIds?: string[]): Promise<PayrollExtras> {
  const people = (await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => !userIds || userIds.includes(u.id));
  return {
    corrected: (await payrollCorrections(db, s, userIds)).months,
    leaving: await leavingIn(db, s.org, people, data.year, data.month, toISODate(new Date(), s.org.time_zone)),
    telework: await teleworkYear(db, s, data.year, data.month, userIds),
    absences: await absenceSpans(db, s.org.id, data),
    sickPay: await reducedSickPay(db, s.org, data.year, data.month, data.employees.map((e) => e.user.id)),
    casual: await casualWork(db, s, data),
    late: await latePayItems(db, s, data, userIds),
    // the last month of a quarter settles its extra hours
    quarter: data.month % 3 === 0 ? await extraHours(db, s, data.year, quarterOf(data.month), { userIds }) : [],
  };
}

export interface PayrollFiles {
  people: number;
  /** Every month that needs an approval had it when the files were made. */
  complete: boolean;
  /** What the files hold and payroll was not told yet, to be marked as handed over. */
  approvals: ReportedPeriod[];
  items: string[];
  files: Array<{ name: string; content: Uint8Array }>;
}

/** The file for the payroll program, if one is set up. */
export function programFile(org: OrgRow, data: OrgMonth): { name: string; content: Uint8Array } | null {
  const format = storedFormat(org.settings);
  return format && { name: `Importdatei_${fileStem(org, data.year, data.month)}.csv`, content: importFile(format, wageRows(org, data)) };
}

/** Everything payroll gets for one company and month: the workbook, the wage types and, if there are any, the corrections. */
export async function payrollFiles(db: DbClient, s: Session, year: number, month: number): Promise<PayrollFiles> {
  const data = await payrollMonth(db, s, year, month);
  const extras = await payrollExtras(db, s, data);
  const { corrected, late } = extras;
  const stem = fileStem(s.org, year, month);
  const program = programFile(s.org, data);
  const csv = (name: string, text: string) => ({ name: `${name}_${stem}.csv`, content: new TextEncoder().encode(text) });
  return {
    people: data.employees.length,
    complete: data.employees.every((e) => isFrozenStatus(e.period?.status) || !needsApproval(e)),
    approvals: approvalsIn(data, corrected),
    items: openPayItems(data.items ?? [], late),
    files: [
      { name: `Lohnverrechnung_${stem}.xlsx`, content: new Uint8Array(await buildPayrollXlsx(s.org, data, extras)) },
      csv('Lohnarten', buildPayrollCsv(s.org, data)),
      ...(program ? [program] : []),
      ...(late.length || corrected.some((m) => m.rows.length) ? [csv('Korrekturen', buildCorrectionsCsv(corrected, late))] : []),
    ],
  };
}
