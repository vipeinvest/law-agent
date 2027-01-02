import { allowancesIn, allowancesOf, type Allowance } from '@/domain/allowances';
import { PAY_UNITS } from '@/domain/pay-items';
import { contractsBetween } from '@/domain/contract';
import { paidOut } from '@/domain/settlement';
import type { Employment, PeriodSummary } from '@/domain/types';
import type { OrgRow } from '../org';
import type { PayItem } from '../pay-items';
import { hoursDecimal, type OrgMonth } from './common';

/** Default wage-type codes – adjustable per organisation in settings.payrollCodes. */
export const DEFAULT_PAYROLL_CODES: Record<string, { code: string; label: string; unit: 'h' | 'd' }> = {
  normal: { code: '1000', label: 'Normalstunden', unit: 'h' },
  mehrarbeit: { code: '1050', label: 'Mehrarbeit (Teilzeit)', unit: 'h' },
  difference: { code: '1060', label: 'Mehrarbeit laut KV (Differenz auf 40 h)', unit: 'h' },
  ot50: { code: '1100', label: 'Überstunden 50 %', unit: 'h' },
  payout: { code: '1110', label: 'Zeitguthaben ausbezahlt (ohne Zuschlag)', unit: 'h' },
  bonus50: { code: '1150', label: 'Nur Zuschlag 50 % (Stunde als Zeitausgleich)', unit: 'h' },
  ot100: { code: '1200', label: 'Überstunden 100 % (Nacht/So/Feiertag)', unit: 'h' },
  bonus100: { code: '1250', label: 'Nur Zuschlag 100 % (Stunde als Zeitausgleich)', unit: 'h' },
  travel: { code: '1300', label: 'Reisezeit', unit: 'h' },
  night: { code: '1400', label: 'Nachtstunden (Zuschlagsbasis)', unit: 'h' },
  sunday: { code: '1410', label: 'Sonntagsstunden (Zuschlagsbasis)', unit: 'h' },
  holidayWork: { code: '1420', label: 'Feiertagsarbeit (Zuschlagsbasis)', unit: 'h' },
  holidayPay: { code: '1430', label: 'Feiertagsarbeitsentgelt', unit: 'h' },
  oncall: { code: '1500', label: 'Rufbereitschaft', unit: 'h' },
  vacation: { code: '2000', label: 'Urlaub', unit: 'd' },
  sick: { code: '2100', label: 'Krankenstand', unit: 'd' },
  time_comp: { code: '2200', label: 'Zeitausgleich', unit: 'd' },
  care_leave: { code: '2300', label: 'Pflegefreistellung', unit: 'd' },
  special_leave: { code: '2400', label: 'Sonderurlaub / Dienstverhinderung', unit: 'd' },
  training: { code: '2500', label: 'Fortbildung', unit: 'd' },
  unpaid: { code: '2600', label: 'Unbezahlt', unit: 'd' },
  bad_weather: { code: '2650', label: 'Schlechtwetter (60 %)', unit: 'h' },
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

/** All wage types with some of them changed, to be stored as a whole: a single stored one would take its number away from the others. */
export const withCodes = (org: OrgRow, changed: Record<string, { code: string; label?: string }>): Record<string, { code: string; label: string }> =>
  Object.fromEntries(Object.entries(payrollCodes(org)).map(([k, c]) => [k, { code: changed[k]?.code ?? c.code, label: changed[k]?.label ?? c.label }]));

export interface WageRow {
  /** Of the wage type; pay items have none. Travel that is part of the hours is told apart: `travelIncluded`. */
  key?: string;
  pn: string;
  name: string;
  month: string;
  code: string;
  label: string;
  qty: number;
  unit: (typeof PAY_UNITS)[keyof typeof PAY_UNITS];
}

/**
 * Overtime and extra hours that an all-in salary covers: none where they are paid or kept as time for this person or
 * this month all the same. Months approved before both parts were told apart stay as they were reported.
 */
export const inSalary = (s: PeriodSummary, emp: Employment): NonNullable<PeriodSummary['allInOvertime']> =>
  s.settlement && !s.settlement.covered ? { ot50: 0, ot100: 0, extra: 0 } :
  s.allInOvertime ?? (contractsBetween(emp, s.from, s.to).every((c) => c.contract.allIn) ? { ot50: s.overtime50Minutes, ot100: s.overtime100Minutes, extra: s.mehrarbeitMinutes, difference: s.differenceMinutes } : { ot50: 0, ot100: 0, extra: 0 });

/** Reported to payroll and still in the time account: nothing settles these hours. */
export function countsTwice(s: PeriodSummary, emp: Employment): boolean {
  const covered = inSalary(s, emp);
  return !s.settlement && s.overtimeMinutes + s.mehrarbeitMinutes > covered.ot50 + covered.ot100 + covered.extra;
}

/** Overtime that payroll has to pay for a month. An all-in salary holds it already. */
export function payable(s: PeriodSummary, emp: Employment): Record<'mehrarbeit' | 'difference' | 'ot50' | 'ot100' | 'payout' | 'bonus50' | 'bonus100', number> {
  const x = s.settlement;
  const extra = { payout: paidOut(s, 'payout'), bonus50: x?.bonusPaid ? x.kept50 : 0, bonus100: x?.bonusPaid ? x.kept100 : 0 };
  const covered = inSalary(s, emp);
  /** Where only some are paid, those with the surcharge of the law come first. */
  const split = (paid: number) => {
    const most = Math.max(0, (s.differenceMinutes ?? 0) - (covered.difference ?? 0));
    const difference = Math.min(most, Math.max(0, paid - (s.mehrarbeitMinutes - covered.extra - most)));
    return { mehrarbeit: paid - difference, difference };
  };
  if (x) return { ...split(x.paidExtra), ot50: x.paid50 + paidOut(s, 'payout50'), ot100: x.paid100, ...extra };
  return { ...split(s.mehrarbeitMinutes - covered.extra), ot50: s.overtime50Minutes - covered.ot50, ot100: s.overtime100Minutes - covered.ot100, ...extra };
}

/** Hours (decimal) and days of a month per wage type, by the contract the month was worked out with. */
export function wageValues(s: PeriodSummary, emp: Employment): Record<string, number> {
  return {
    normal: hoursDecimal(normalMinutes(s)),
    ...Object.fromEntries(Object.entries(payable(s, emp)).map(([k, minutes]) => [k, hoursDecimal(minutes)])),
    travel: hoursDecimal(s.travelMinutes),
    night: hoursDecimal(s.nightMinutes),
    sunday: hoursDecimal(s.sundayMinutes),
    holidayWork: hoursDecimal(s.holidayMinutes),
    holidayPay: hoursDecimal(s.holidayPaidMinutes ?? 0),
    oncall: hoursDecimal(s.oncallMinutes),
    ...s.absenceDays,
    // a free contract has vacation where it was agreed, and no other paid day away
    ...(emp.freelance && Object.fromEntries(Object.keys(s.absenceDays).filter((k) => k !== 'vacation' || !emp.vacationDaysPerYear).map((k) => [k, 0]))),
    bad_weather: emp.freelance ? 0 : hoursDecimal(s.badWeatherMinutes ?? 0),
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
    const values = wageValues(e.summary, e.employment);
    const rows: WageRow[] = Object.entries(codes)
      .filter(([k]) => values[k] || k === 'balanceEnd')
      .map(([k, c]) => ({
        key: k === 'travel' && e.rules.travelCountsAsWork ? 'travelIncluded' : k,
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

const minuteOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
/** Whether two spans of the day have a minute in common; both may go over midnight. */
function meet(a: { start: string; end: string }, b: { start: string; end: string }): boolean {
  const span = (w: typeof a) => ((from, to) => [from, to > from ? to : to + 1440])(minuteOf(w.start), minuteOf(w.end));
  const [[a1, a2], [b1, b2]] = [span(a), span(b)];
  return [-1440, 0, 1440].some((n) => a1 + n < b2 && b1 < a2 + n);
}

/**
 * Hours of the night, of Sundays and of holidays are told to payroll for its surcharges. Where an allowance counts the same
 * ones, only one of both may be paid: which wage types that are, and the allowances beside them.
 */
export function paidTwice(org: OrgRow, data: Pick<OrgMonth, 'year' | 'month' | 'employees' | 'items'>): Array<{ wage: string; code: string; allowances: string[] }> {
  const rules = allowancesIn(allowancesOf(org.settings), `${data.year}-${String(data.month).padStart(2, '0')}`);
  const codes = payrollCodes(org);
  const onFreeDays = (r: Allowance) => (r.days === 'sunday' || r.days === 'off') && (r.kind === 'hours' || r.kind === 'work');
  const same: Record<'night' | 'sunday' | 'holidayWork', (r: Allowance, e: OrgMonth['employees'][number]) => boolean> = {
    night: (r, e) => e.summary.nightMinutes > 0 && (r.kind === 'night' || r.kind === 'hospitality' || (!!r.window && meet(r.window, { start: e.rules.nightStart, end: e.rules.nightEnd }))),
    sunday: (r, e) => e.summary.sundayMinutes > 0 && onFreeDays(r),
    holidayWork: (r, e) => e.summary.holidayMinutes > 0 && onFreeDays(r),
  };
  return (Object.keys(same) as Array<keyof typeof same>).flatMap((k) => {
    // a lump sum for each night is no hours
    const found = rules.filter((r) => (r.unit === 'h' || r.kind === 'hospitality') && data.employees.some((e) => same[k](r, e) && data.items?.some((i) => i.userId === e.user.id && i.allowance === r.id)));
    return found.length ? [{ wage: codes[k].label, code: codes[k].code, allowances: found.map((r) => r.label) }] : [];
  });
}
/** In words, for the page and the file. */
export const twiceText = ({ wage, code, allowances }: ReturnType<typeof paidTwice>[number]): string =>
  `„${wage}“${code && ` (Lohnart ${code})`} und ${allowances.map((a) => `„${a}“`).join(', ')} zählen dieselben Stunden. Ein Zuschlag dafür darf nur einmal bezahlt werden.`;

export const itemRow = (i: PayItem): WageRow => ({ pn: i.pn, name: i.name, month: `${i.year}-${String(i.month).padStart(2, '0')}`, code: i.code, label: i.label, qty: i.qty, unit: PAY_UNITS[i.unit] });

/** Travel that counts as work is part of the hours above and must not be paid a second time. */
export const wageLabel = (key: string, label: string, travelCountsAsWork: boolean) => (key === 'travel' && travelCountsAsWork && !/enthalten/i.test(label) ? `davon ${label} (enthalten)` : label);

/** Paid work on holidays has a wage type of its own. */
export const normalMinutes = (s: PeriodSummary) => Math.max(0, s.workedMinutes - s.overtimeMinutes - s.mehrarbeitMinutes - (s.holidayPaidMinutes ?? 0));
