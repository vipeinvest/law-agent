import 'server-only';
import type { DbClient } from '@/db/client';
import { contractsBetween, describeContract } from '@/domain/contract';
import { addDays, eachDay, monthRange } from '@/domain/time';
import { fmtDate } from '../format';
import { listOrgAbsences, type AbsenceRow } from '../repo';
import type { OrgMonth } from './common';

export interface AbsenceSpan {
  pn: string;
  name: string;
  type: AbsenceRow['type'];
  from: string;
  to: string;
  halfDay: boolean;
  minutes?: number | null;
  calendarDays: number;
}

/** Approved absences of the month with their first and last day, also outside of it. Records that follow each other are one. */
export async function absenceSpans(db: DbClient, orgId: string, data: OrgMonth): Promise<AbsenceSpan[]> {
  const { from, to } = monthRange(data.year, data.month);
  const rows = await listOrgAbsences(db, orgId, addDays(from, -180), addDays(to, 180), 'approved');
  return data.employees.flatMap((e) => {
    const spans: AbsenceSpan[] = [];
    for (const a of rows.filter((x) => x.user_id === e.user.id)) {
      const before = spans.find((x) => x.type === a.type && !x.halfDay && !a.half_day && a.date_from <= addDays(x.to, 1) && a.date_to >= addDays(x.from, -1));
      if (before) {
        if (a.date_to > before.to) before.to = a.date_to;
      } else spans.push({ pn: e.user.personnel_no || '', name: e.user.name, type: a.type, from: a.date_from, to: a.date_to, halfDay: a.half_day, minutes: a.minutes, calendarDays: 0 });
    }
    return spans.filter((x) => x.from <= to && x.to >= from).map((x) => ({ ...x, calendarDays: Array.from(eachDay(x.from, x.to)).length }));
  });
}

export interface StaffChange {
  pn: string;
  name: string;
  date: string;
  what: 'Eintritt' | 'Vertrag geändert' | 'Austritt';
  before: string;
  after: string;
}

/** Who started, left or got another contract in the month. */
export function staffChanges(data: OrgMonth): StaffChange[] {
  const { from, to } = monthRange(data.year, data.month);
  const inMonth = (d: string | null | undefined): d is string => !!d && d >= from && d <= to;
  return data.employees.flatMap((e) => {
    const { startDate, endDate } = e.employment;
    const who = { pn: e.user.personnel_no || '', name: e.user.name };
    const contracts = contractsBetween(e.employment, from, to);
    const at = (d: string) => describeContract(contracts.filter((c) => c.from <= d).at(-1)!.contract);
    return [
      ...(inMonth(startDate) ? [{ ...who, date: startDate, what: 'Eintritt' as const, before: '', after: at(startDate) }] : []),
      ...contracts.slice(1).flatMap((c, i) => (startDate && c.from <= startDate ? [] : [{ ...who, date: c.from, what: 'Vertrag geändert' as const, before: describeContract(contracts[i].contract, c.contract), after: describeContract(c.contract, contracts[i].contract) }])),
      ...(inMonth(endDate) ? [{ ...who, date: endDate, what: 'Austritt' as const, before: at(endDate), after: `letzter Arbeitstag ${fmtDate(endDate)}` }] : []),
    ].sort((a, b) => a.date.localeCompare(b.date));
  });
}
