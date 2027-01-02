import 'server-only';
import { holidayMap } from '@/domain/holidays';
import { evaluatePeriod } from '@/domain/rules';
import { addDays, eachDay, isoWeekday, localDateTimeToInstant, monthRange, toISODate } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type Employment, type EntryLocation, type TimeEntry } from '@/domain/types';
import { buildPayrollXlsx } from './export/payroll-xlsx';
import type { OrgMonth } from './export/common';
import type { AbsenceSpan } from './export/staff-changes';
import type { OrgRow, UserRow } from './org';
import type { PayItem } from './pay-items';
import { prevMonth } from './period';

const R = DEFAULT_RULES;
type Shift = { start: string; end: string; pause: number; at?: EntryLocation };
type Person = { pn: string; name: string; emp?: Partial<Employment>; balance: number; away?: { type: Absence['type']; week: number; days: number[] }; shift: (weekday: number, week: number) => Shift };
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const day = (start: string, end: string, pause = 30, at?: EntryLocation): Shift => ({ start, end, pause, at });

/** The joinery of the start page. `week` counts from 0, the one with the first Monday of the month; what a week before that has is negative. */
const PEOPLE: Person[] = [
  { pn: '004', name: 'Lena Moser', balance: 150, away: { type: 'vacation', week: 2, days: [1, 2] }, shift: (d, w) => (d === 3 && w % 2 === 0 ? day('07:00', '17:30') : day('07:00', '15:30')) },
  { pn: '007', name: 'Jakob Wimmer', balance: 0, away: { type: 'sick', week: 1, days: [1, 2, 3] }, shift: (d, w) => (d === 4 && w === 2 ? day('07:00', '17:45', 45) : day('07:00', '15:30')) },
  { pn: '011', name: 'Emir Hadžić', balance: -90, emp: { weeklyMinutes: 1500 }, shift: (d, w) => (d === 3 && w === 2 ? day('08:00', '16:30') : day('08:00', '13:00', 0)) },
  { pn: '012', name: 'Sofia Grünwald', balance: 420, emp: { weeklyMinutes: 2310 }, shift: (d) => day('08:00', '16:12', 30, d === 5 ? 'remote' : 'office') },
];
/** Pay items show how a program takes amounts beside hours and days. */
export const SAMPLE_ITEMS = [
  { key: 'mileage', pn: '007', label: 'Kilometergeld', code: '5000', qty: 63 },
  { key: 'premium', pn: '004', label: 'Prämie', code: '5100', qty: 150 },
];

const org = { id: 'sample', slug: 'muster', name: 'Muster Tischlerei Holzer', legal_name: 'Tischlerei Holzer (erfunden)', settings: {}, theme: {}, time_zone: R.timeZone } as unknown as OrgRow;

/** A month of four invented people, worked out like a real one, so that a payroll office can try the files before anybody uses Fairhours. */
export function sampleMonth(year: number, month: number): { org: OrgRow; data: OrgMonth; absences: AbsenceSpan[] } {
  const { from, to } = monthRange(year, month);
  const holidays = holidayMap([year - 1, year, year + 1], R.extraHolidays);
  const firstMonday = addDays(from, (8 - isoWeekday(from)) % 7);
  // weeks at the edge of the month count as a whole for overtime
  const days = Array.from(eachDay(addDays(from, -7), addDays(to, 7))).filter((d) => isoWeekday(d) < 6 && (holidays.get(d)?.factor ?? 0) < 1);
  const weekOf = (d: string) => Math.floor((Date.parse(d) - Date.parse(firstMonday)) / 604_800_000);
  const absences: AbsenceSpan[] = [];
  const employees = PEOPLE.map((p): OrgMonth['employees'][number] => {
    const employment: Employment = { ...DEFAULT_EMPLOYMENT, startDate: `${year - 2}-03-01`, openingBalanceMinutes: 0, ...p.emp };
    const away = p.away ? days.filter((d) => d >= from && d <= to && weekOf(d) === p.away!.week && p.away!.days.includes(isoWeekday(d))) : [];
    const entries: TimeEntry[] = days.filter((d) => !away.includes(d)).map((d) => {
      // on 24 and 31 December the other half of the day is worked
      const s = holidays.has(d) ? day('08:00', clock(480 + employment.weeklyMinutes / 10), 0) : p.shift(isoWeekday(d), weekOf(d));
      return { id: `${p.pn}-${d}`, userId: p.pn, date: d, startAt: localDateTimeToInstant(d, s.start, R.timeZone), endAt: localDateTimeToInstant(d, s.end, R.timeZone), breakMinutes: s.pause, durationMinutes: null, type: 'work', location: s.at ?? 'office', projectId: null, note: null, source: 'timer', status: 'approved' };
    });
    if (away.length) absences.push({ pn: p.pn, name: p.name, type: p.away!.type, from: away[0], to: away.at(-1)!, halfDay: false, calendarDays: Array.from(eachDay(away[0], away.at(-1)!)).length });
    const summary = evaluatePeriod({
      userId: p.pn, year, month, rules: R, employment, entries, balanceStartMinutes: p.balance, now: `${addDays(to, 8)}T12:00:00Z`,
      absences: away.map((d) => ({ id: d, userId: p.pn, dateFrom: d, dateTo: d, type: p.away!.type, portion: 1, note: null, status: 'approved' })),
    });
    return {
      summary, employment, org, rules: R, projects: [], submission: null, approverName: null, changedAfterSubmission: false, recalculatedAfterSubmission: false, keptTerms: false, differences: [], corrections: [], openMonths: {},
      user: { id: p.pn, org_id: org.id, email: null, name: p.name, personnel_no: p.pn, role: 'employee' } as UserRow,
      period: { status: 'approved', submitted_at: null, approved_at: null } as OrgMonth['employees'][number]['period'],
    };
  });
  const items = SAMPLE_ITEMS.map((i): PayItem => ({ id: i.key, userId: i.pn, pn: i.pn, name: PEOPLE.find((p) => p.pn === i.pn)!.name, year, month, label: i.label, code: i.code, qty: i.qty, unit: 'eur', reported: false, allowance: null }));
  return { org, data: { year, month, employees, items }, absences };
}

const made = new Map<string, Promise<Uint8Array>>();
/** The workbook of a month is the same for everybody. */
export function sampleWorkbook(year: number, month: number): Promise<Uint8Array> {
  const key = `${year}-${month}`;
  const build = () => {
    const { org: firm, data, absences } = sampleMonth(year, month);
    return buildPayrollXlsx(firm, data, { absences });
  };
  const file = made.get(key) ?? build();
  made.set(key, file);
  file.catch(() => made.delete(key));
  return file;
}

/** The month payroll works on, and the running one; no others, so that nobody can make the server build more files. */
export function sampleMonths(now = new Date()): Array<[number, number]> {
  const today = toISODate(now, R.timeZone);
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  return [prevMonth(y, m), [y, m]];
}
