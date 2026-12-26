import { formatHoursInput, parseHours } from './hours';
import { formatMinutes } from './time';

/** Minutes of each weekday (ISO), for contracts whose days are not equally long. */
export type DayHours = Partial<Record<number, number>>;
/** The same as somebody types it. */
export type DayTexts = Record<number, string>;

/** Longest day that can be entered. */
const MOST = 720;
const sumOf = (workDays: number[], hours: DayHours): number => workDays.reduce((n, d) => n + (hours[d] ?? 0), 0);

/** Whether the days have hours of their own that make up the week. */
export const fitsWeek = (workDays: number[], weeklyMinutes: number, hours: DayHours): boolean => workDays.length > 0 && workDays.every((d) => (hours[d] ?? 0) > 0) && sumOf(workDays, hours) === weeklyMinutes;

/** The usual days of the company, for somebody who works the same week. */
export const usualDayHours = (rules: { defaultDayHours?: DayHours | null }, emp: { weeklyMinutes: number; workDays: number[]; targetMode?: string }): DayHours | undefined => {
  const hours = rules.defaultDayHours;
  return hours && emp.targetMode !== 'plan' && Object.keys(hours).length === emp.workDays.length && fitsWeek(emp.workDays, emp.weeklyMinutes, hours) ? hours : undefined;
};

export const dayTexts = (hours: DayHours | null | undefined): DayTexts | null => (hours && Object.keys(hours).length ? Object.fromEntries(Object.entries(hours).map(([d, m]) => [d, formatHoursInput(m!)])) : null);

/** Days to begin with: in a full week from Monday to Friday mostly the Friday is short, otherwise all are the same. */
export function firstDayTexts(workDays: number[], weeklyMinutes: number | null): DayTexts {
  const n = workDays.length;
  if (!n || !weeklyMinutes) return Object.fromEntries(workDays.map((d) => [d, '']));
  const long = weeklyMinutes >= 2280 && weeklyMinutes <= 2400 && workDays.join() === '1,2,3,4,5' ? (weeklyMinutes === 2400 ? 540 : 510) : Math.round(weeklyMinutes / n / 5) * 5;
  return Object.fromEntries(workDays.map((d, i) => [d, formatHoursInput(i < n - 1 ? long : weeklyMinutes - long * (n - 1))]));
}

/** Reads what stands in the fields; `sum` is null while a day is missing. */
export function readDays(workDays: number[], texts: DayTexts): { hours: DayHours; sum: number | null; wrong: number | null } {
  const hours: DayHours = {};
  let wrong: number | null = null;
  for (const d of workDays) {
    const minutes = parseHours(texts[d] ?? '');
    if (!minutes || minutes > MOST) wrong ??= d;
    else hours[d] = minutes;
  }
  return { hours, sum: wrong === null ? sumOf(workDays, hours) : null, wrong };
}

/** What the last day has to be so that the week fits; null when no sensible number comes out. */
export function restOfWeek(workDays: number[], texts: DayTexts, weeklyMinutes: number): number | null {
  const { sum } = readDays(workDays.slice(0, -1), texts);
  const rest = sum === null ? 0 : weeklyMinutes - sum;
  return workDays.length > 1 && rest > 0 && rest <= MOST ? rest : null;
}

const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
/** "Mo–Do 8:30, Fr 4:30": neighbouring days of the same length together. */
export function describeDayHours(workDays: number[], hours: DayHours): string {
  const runs: Array<{ from: number; to: number; minutes: number }> = [];
  for (const d of [...workDays].sort()) {
    const minutes = hours[d] ?? 0;
    const last = runs.at(-1);
    if (last && last.to === d - 1 && last.minutes === minutes) last.to = d;
    else runs.push({ from: d, to: d, minutes });
  }
  return runs.map((r) => `${DAYS[r.from - 1]}${r.to > r.from ? `${r.to > r.from + 1 ? '–' : ', '}${DAYS[r.to - 1]}` : ''} ${formatMinutes(r.minutes)}`).join(', ');
}
