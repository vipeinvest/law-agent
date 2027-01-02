/**
 * Checks a timesheet somebody already has against the limits of AZG and ARG.
 * Runs in the browser of the visitor: nothing of the list is sent anywhere.
 */
import type { ListedShift, ReadSheet } from './read-timesheet';
import { evaluatePeriod } from './rules';
import { addDays, isoWeekday, localDateTimeToInstant, minutesBetween } from './time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type ISODate, type TimeEntry, type Violation, type ViolationCode } from './types';

export interface CheckFinding {
  code: ViolationCode | 'SATURDAY_LATE';
  /** false: allowed under conditions, only worth a look. */
  breach: boolean;
  text: string;
}
export interface CheckedDay {
  date: ISODate;
  shifts: ListedShift[];
  workedMinutes: number;
  pauseMinutes: number;
  findings: CheckFinding[];
}
export interface CheckedPerson {
  name: string;
  days: CheckedDay[];
  workedMinutes: number;
}

const hm = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
const R = DEFAULT_RULES;
const TEXTS: Partial<Record<ViolationCode, (v: Violation) => string>> = {
  DAILY_MAX_EXCEEDED: (v) => `${hm(R.maxDailyMinutes + v.minutes!)} Stunden gearbeitet, erlaubt sind höchstens 12`,
  BREAK_MISSING: (v) => `${R.minBreakMinutes - v.minutes!} Minuten Pause, nötig sind 30`,
  REST_TOO_SHORT: (v) => `Nur ${hm(R.minDailyRestMinutes - v.minutes!)} Stunden Ruhe seit dem letzten Dienst, nötig sind 11`,
  WEEKLY_MAX_EXCEEDED: (v) => `${hm(R.maxWeeklyMinutes + v.minutes!)} Stunden in dieser Woche, erlaubt sind höchstens 60`,
  AVG_17W_EXCEEDED: () => 'Mehr als 48 Stunden pro Woche im Schnitt der letzten 17 Wochen',
  WEEKEND_REST_SHORT: () => 'Keine 36 Stunden Ruhe am Stück am Wochenende',
  ENTRY_OVERLAP: () => 'Zwei Zeilen überschneiden sich',
  SUNDAY_WORK: () => 'Arbeit am Sonntag ist nur mit einer Ausnahme erlaubt, etwa im Gastgewerbe',
  HOLIDAY_WORK: () => 'Arbeit am Feiertag wird zusätzlich bezahlt',
};

/** `weekendWork`: people regularly work on weekends and have their free days during the week. */
export function checkTimesheet({ shifts, absent }: Pick<ReadSheet, 'shifts' | 'absent'>, weekendWork: boolean): CheckedPerson[] {
  const people = new Map<string, ListedShift[]>();
  for (const s of shifts) {
    const own = people.get(s.person);
    if (own) own.push(s);
    else people.set(s.person, [s]);
  }
  return [...people].map(([name, own]) => {
    const entries: TimeEntry[] = own.map((s, i) => {
      const startAt = localDateTimeToInstant(s.date, s.start, R.timeZone);
      const same = localDateTimeToInstant(s.date, s.end, R.timeZone);
      return { id: String(i), userId: 'x', date: s.date, startAt, endAt: same > startAt ? same : localDateTimeToInstant(addDays(s.date, 1), s.end, R.timeZone), breakMinutes: s.breakMinutes ?? 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'import', status: 'approved' };
    });
    const days = new Map<ISODate, CheckedDay>();
    own.forEach((s, i) => {
      const d = days.get(s.date) ?? { date: s.date, shifts: [], workedMinutes: 0, pauseMinutes: 0, findings: [] };
      d.shifts.push(s);
      d.pauseMinutes += s.breakMinutes ?? 0;
      d.workedMinutes += minutesBetween(entries[i].startAt!, entries[i].endAt!) - (s.breakMinutes ?? 0);
      days.set(s.date, d);
    });
    const dates = [...days.keys()].sort();
    // weeks with vacation or sick leave stay out of the average
    const absences: Absence[] = absent.filter((a) => a.person === name && !days.has(a.date)).map((a, i) => ({ id: `a${i}`, userId: 'x', dateFrom: a.date, dateTo: a.date, type: 'vacation', portion: 1, note: null, status: 'approved' }));
    const seen = new Set<string>();
    for (const month of new Set(dates.map((d) => d.slice(0, 7)))) {
      const [year, m] = month.split('-').map(Number);
      const result = evaluatePeriod({ userId: 'x', year, month: m, rules: { ...R, weekendWork }, employment: DEFAULT_EMPLOYMENT, entries, absences, balanceStartMinutes: 0 });
      for (const v of [...result.days, ...result.weeks].flatMap((d) => d.violations)) {
        const text = v.code === 'WEEKEND_REST_SHORT' && weekendWork ? 'In dieser Woche fehlen 36 Stunden Ruhe am Stück mit einem ganzen freien Tag' : TEXTS[v.code]?.(v);
        if (!text || seen.has(`${v.code} ${v.date}`)) continue;
        seen.add(`${v.code} ${v.date}`);
        // a finding about the week stands at its last day of work
        const day = days.get(v.date) ?? days.get(dates.filter((d) => d <= v.date).pop() ?? dates[0])!;
        const unknown = v.code === 'BREAK_MISSING' && day.shifts.length === 1 && day.shifts[0].breakMinutes === null;
        day.findings.push({ code: v.code, breach: v.severity !== 'info', text: unknown ? 'Keine Pause eingetragen, nötig sind 30 Minuten' : text });
      }
    }
    const list = dates.map((d) => days.get(d)!);
    if (!weekendWork) for (const d of list) if (isoWeekday(d.date) === 6 && d.shifts.some((s) => s.end > '13:00' || s.end <= s.start)) d.findings.push({ code: 'SATURDAY_LATE', breach: false, text: 'Arbeit am Samstag nach 13 Uhr ist nur mit einer Ausnahme erlaubt, etwa im Handel' });
    for (const d of list) d.shifts.sort((a, b) => a.start.localeCompare(b.start));
    return { name, days: list, workedMinutes: list.reduce((n, d) => n + d.workedMinutes, 0) };
  });
}
