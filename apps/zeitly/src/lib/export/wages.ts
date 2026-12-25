import { PAY_UNITS } from '@/domain/pay-items';
import type { PeriodSummary } from '@/domain/types';
import type { OrgRow } from '../org';
import type { PayItem } from '../pay-items';
import { hoursDecimal, type OrgMonth } from './common';

/** Default wage-type codes – adjustable per organisation in settings.payrollCodes. */
export const DEFAULT_PAYROLL_CODES: Record<string, { code: string; label: string; unit: 'h' | 'd' }> = {
  normal: { code: '1000', label: 'Normalstunden', unit: 'h' },
  mehrarbeit: { code: '1050', label: 'Mehrarbeit (Teilzeit)', unit: 'h' },
  ot50: { code: '1100', label: 'Überstunden 50 %', unit: 'h' },
  ot100: { code: '1200', label: 'Überstunden 100 % (Nacht/So/Feiertag)', unit: 'h' },
  travel: { code: '1300', label: 'Reisezeit', unit: 'h' },
  night: { code: '1400', label: 'Nachtstunden (Zuschlagsbasis)', unit: 'h' },
  sunday: { code: '1410', label: 'Sonntagsstunden (Zuschlagsbasis)', unit: 'h' },
  holidayWork: { code: '1420', label: 'Feiertagsarbeit (Zuschlagsbasis)', unit: 'h' },
  oncall: { code: '1500', label: 'Rufbereitschaft', unit: 'h' },
  vacation: { code: '2000', label: 'Urlaub', unit: 'd' },
  sick: { code: '2100', label: 'Krankenstand', unit: 'd' },
  time_comp: { code: '2200', label: 'Zeitausgleich', unit: 'd' },
  care_leave: { code: '2300', label: 'Pflegefreistellung', unit: 'd' },
  special_leave: { code: '2400', label: 'Sonderurlaub / Dienstverhinderung', unit: 'd' },
  training: { code: '2500', label: 'Fortbildung', unit: 'd' },
  unpaid: { code: '2600', label: 'Unbezahlt', unit: 'd' },
  holiday: { code: '2700', label: 'Feiertag (bezahlt)', unit: 'd' },
  other: { code: '2800', label: 'Sonstige bezahlte Abwesenheit', unit: 'd' },
  remoteDays: { code: '3000', label: 'Reine Telearbeitstage', unit: 'd' },
  balanceEnd: { code: '9000', label: 'Zeitkonto Saldo Monatsende', unit: 'h' },
};

export function payrollCodes(org: OrgRow): typeof DEFAULT_PAYROLL_CODES {
  const custom = (org.settings as { payrollCodes?: Record<string, { code?: string; label?: string }> }).payrollCodes || {};
  const out: typeof DEFAULT_PAYROLL_CODES = { ...DEFAULT_PAYROLL_CODES };
  for (const [k, v] of Object.entries(custom)) if (out[k]) out[k] = { ...out[k], ...v };
  // a wage type added later must not take over a code that the company uses for something else
  const own = new Set(Object.values(custom).map((v) => v.code));
  for (const [k, c] of Object.entries(out)) if (!custom[k] && own.has(c.code)) out[k] = { ...c, code: '' };
  return out;
}

export interface WageRow {
  pn: string;
  name: string;
  month: string;
  code: string;
  label: string;
  qty: number;
  unit: (typeof PAY_UNITS)[keyof typeof PAY_UNITS];
}

/** Hours (decimal) and days of a month per wage type. */
export function wageValues(s: PeriodSummary): Record<string, number> {
  return {
    normal: hoursDecimal(normalMinutes(s)),
    mehrarbeit: hoursDecimal(s.mehrarbeitMinutes),
    ot50: hoursDecimal(s.overtime50Minutes),
    ot100: hoursDecimal(s.overtime100Minutes),
    travel: hoursDecimal(s.travelMinutes),
    night: hoursDecimal(s.nightMinutes),
    sunday: hoursDecimal(s.sundayMinutes),
    holidayWork: hoursDecimal(s.holidayMinutes),
    oncall: hoursDecimal(s.oncallMinutes),
    ...s.absenceDays,
    holiday: s.holidayDays,
    remoteDays: s.remoteOnlyDays,
    balanceEnd: hoursDecimal(s.balanceEndMinutes),
  };
}

/** One line per person and wage type and per pay item, the same for the import sheet and the CSV file. Empty ones are left out, except the balance. */
export function wageRows(org: OrgRow, data: OrgMonth): WageRow[] {
  const codes = payrollCodes(org);
  const items = data.items ?? [];
  const known = new Set(data.employees.map((e) => e.user.id));
  const hours = data.employees.flatMap((e) => {
    const values = wageValues(e.summary);
    const rows: WageRow[] = Object.entries(codes)
      .filter(([k]) => values[k] || k === 'balanceEnd')
      .map(([k, c]) => ({
        pn: e.user.personnel_no || '',
        name: e.user.name,
        month: `${data.year}-${String(data.month).padStart(2, '0')}`,
        code: c.code,
        label: wageLabel(k, c.label, e.rules.travelCountsAsWork),
        qty: values[k],
        unit: c.unit === 'h' ? 'Stunden' : 'Tage',
      }));
    return [...rows, ...items.filter((i) => i.userId === e.user.id).map((i) => ({ ...itemRow(i), pn: e.user.personnel_no || '', name: e.user.name }))];
  });
  // people without hours and days in this month, who record no time for example
  return [...hours, ...items.filter((i) => !known.has(i.userId)).map(itemRow)];
}

export const itemRow = (i: PayItem): WageRow => ({ pn: i.pn, name: i.name, month: `${i.year}-${String(i.month).padStart(2, '0')}`, code: i.code, label: i.label, qty: i.qty, unit: PAY_UNITS[i.unit] });

/** Travel that counts as work is part of the hours above and must not be paid a second time. */
export const wageLabel = (key: string, label: string, travelCountsAsWork: boolean) => (key === 'travel' && travelCountsAsWork && !/enthalten/i.test(label) ? `davon ${label} (enthalten)` : label);

export const normalMinutes = (s: PeriodSummary) => Math.max(0, s.workedMinutes - s.overtimeMinutes - s.mehrarbeitMinutes);
