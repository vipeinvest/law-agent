import type { PeriodSummary } from '@/domain/types';
import { toLocalTime } from '@/domain/time';
import { balanceOf } from '@/domain/workday';
import { absenceLabel, fmtDate, fmtH, TYPE_LABELS } from './format';

/** Payroll reads the month on a page of its own, everybody else where they also change it. */
export const monthHref = (userId: string, year: number, month: number, payroll: boolean) => `/admin/${payroll ? 'export/monat' : 'mitarbeiter'}/${userId}?m=${year}-${String(month).padStart(2, '0')}`;

export interface MonthDay {
  date: string;
  /** "Mo, 2.11." */
  label: string;
  /** One line for each entry: "07:00–12:00", "8:00 h" where only the length is known, "Reisezeit 07:00–09:00". */
  times: string[];
  /** Minutes, 0 without a break. */
  breakMinutes: number;
  worked: string;
  target: string;
  /** What the day changes in the account; empty when it counts for nothing. */
  difference: string;
  minus: boolean;
  /** Holiday and absences. */
  kind: string;
  free: boolean;
}

/** The days of a month for payroll: times and what they are paid as. Notes, projects and hints to the team stay out. */
export function monthDays(summary: Pick<PeriodSummary, 'days'>, timeZone: string): MonthDay[] {
  return summary.days.map((d) => {
    const counts = (d.isWorkDay || d.workedMinutes > 0) && !d.beforeAccount;
    const difference = counts ? balanceOf(d) : 0;
    return {
      date: d.date,
      label: fmtDate(d.date, { weekday: true, year: false }),
      times: d.entries.map((e) => `${e.type === 'work' ? '' : `${TYPE_LABELS[e.type]} `}${e.startAt ? `${toLocalTime(e.startAt, timeZone)}–${e.endAt ? toLocalTime(e.endAt, timeZone) : 'offen'}` : fmtH(e.durationMinutes ?? 0)}`),
      breakMinutes: d.breakMinutes,
      worked: d.workedMinutes ? fmtH(d.workedMinutes) : '',
      target: d.targetMinutes ? fmtH(d.targetMinutes) : '',
      difference: difference ? fmtH(difference, true) : '',
      minus: difference < 0,
      kind: [d.holidayName, d.absenceType && absenceLabel(d)].filter(Boolean).join(', '),
      free: d.weekday >= 6 || d.isHoliday,
    };
  });
}
