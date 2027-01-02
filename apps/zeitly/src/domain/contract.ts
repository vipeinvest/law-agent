import { describeDayHours } from './day-hours';
import { parseHours } from './hours';
import { addDays, diffDays, formatMinutes, weekStart } from './time';
import type { ContractTerms, Employment, ISODate, OrgRules, TwoWeeks } from './types';

const FIELDS = ['weeklyMinutes', 'workDays', 'dailyPattern', 'weeks', 'gleitzeit', 'allIn', 'targetMode', 'readinessWeekMinutes', 'averagingWeekMinutes', 'vacationDaysPerYear'] as const satisfies ReadonlyArray<keyof ContractTerms>;

function termsOf(emp: Employment): ContractTerms {
  return Object.fromEntries(FIELDS.filter((f) => emp[f] !== undefined).map((f) => [f, emp[f]])) as unknown as ContractTerms;
}

/** Whether a day is in a first of two weeks in turn. */
export const inFirstWeek = (weeks: TwoWeeks, date: ISODate): boolean => diffDays(weekStart(weeks.since), weekStart(date)) % 14 === 0;

/** The contract as it is on a day: with two weeks in turn, hours and days are those of its week. */
export function contractOn(emp: Employment, date: ISODate): Employment {
  const agreed = agreedOn(emp, date);
  const { weeks, ...c } = agreed;
  if (!weeks || c.targetMode === 'plan') return agreed;
  const dailyPattern = inFirstWeek(weeks, date) ? weeks.first : weeks.second;
  return { ...c, dailyPattern, workDays: daysOfWeek(dailyPattern), weeklyMinutes: sumOfWeek(dailyPattern) };
}
const daysOfWeek = (hours: NonNullable<Employment['dailyPattern']>) => [1, 2, 3, 4, 5, 6, 7].filter((d) => (hours[d] ?? 0) > 0);
const sumOfWeek = (hours: NonNullable<Employment['dailyPattern']>) => Object.values(hours).reduce<number>((n, m) => n + (m ?? 0), 0);
/** What two weeks in turn come to: the average of their hours, and the days of both. */
export const termsOfWeeks = ({ first, second }: Pick<TwoWeeks, 'first' | 'second'>) => ({ weeklyMinutes: Math.round((sumOfWeek(first) + sumOfWeek(second)) / 2), workDays: daysOfWeek({ ...first, ...second }) });
/** Working days a week, 4.5 with every other Friday off. */
export const weekDaysOf = (t: Pick<ContractTerms, 'workDays' | 'weeks'>): number => (t.weeks ? (daysOfWeek(t.weeks.first).length + daysOfWeek(t.weeks.second).length) / 2 : t.workDays.length);

/** What is agreed on a day. What does not change over time (hire date, opening balance …) stays as it is. */
export function agreedOn(emp: Employment, date: ISODate): Employment {
  if (!emp.earlier?.length) return emp;
  const { earlier, ...now } = emp;
  const then = earlier.find((e) => date <= e.until);
  if (!then) return now;
  const { until: _until, ...terms } = then;
  return { ...now, dailyPattern: undefined, weeks: undefined, targetMode: undefined, readinessWeekMinutes: undefined, averagingWeekMinutes: undefined, ...terms };
}

/** The contracts that apply between two days, each with its first day in that time; two weeks in turn are one. */
export function contractsBetween(emp: Employment, from: ISODate, to: ISODate): Array<{ from: ISODate; contract: Employment }> {
  const starts = [from, ...(emp.earlier ?? []).map((e) => addDays(e.until, 1)).filter((d) => d > from && d <= to)];
  return starts.map((d) => ({ from: d, contract: agreedOn(emp, d) }));
}

/** First day of the contract that is entered last; null when there was never another one. */
export function currentSince(emp: Pick<Employment, 'earlier'>): ISODate | null {
  const last = emp.earlier?.at(-1);
  return last ? addDays(last.until, 1) : null;
}

/** The same turn has the same key, whichever of its Mondays was entered. */
const weeksKey = (w: TwoWeeks) => (inFirstWeek(w, '2024-01-01') ? [w.first, w.second] : [w.second, w.first]).map((h) => [1, 2, 3, 4, 5, 6, 7].map((d) => h[d] || 0));
/** Hours of single days as far as they matter: a roster has its own, and days off need none. */
const patternOf = (t: ContractTerms) => (t.targetMode === 'plan' ? [] : t.weeks ? weeksKey(t.weeks) : [...t.workDays].sort().map((d) => t.dailyPattern?.[d] ?? null));
const key = (t: ContractTerms) => JSON.stringify([t.weeklyMinutes, [...t.workDays].sort(), patternOf(t), !!t.gleitzeit, !!t.allIn, t.targetMode ?? 'contract', t.readinessWeekMinutes ?? 0, t.averagingWeekMinutes ?? 0]);
const sameVacation = (a: ContractTerms, b: ContractTerms) => a.vacationDaysPerYear === undefined || b.vacationDaysPerYear === undefined || a.vacationDaysPerYear === b.vacationDaysPerYear;
/** Hours and days of a contract as one text: whoever has the same one works the same week. */
export const weekKey = (t: ContractTerms) => JSON.stringify([t.weeklyMinutes, [...t.workDays].sort(), t.targetMode ?? 'contract', patternOf(t), ...(t.averagingWeekMinutes ? [t.averagingWeekMinutes] : [])]);
/** The same hours on the same days. */
export const sameDays = (a: ContractTerms, b: ContractTerms) => weekKey(a) === weekKey(b);
/** Vacation in working days for another number of days a week: the weeks stay the same (30 Werktage, § 2 UrlG). In half days. */
export const vacationFor = (days: number, before: number, after: number): number => (before && after && before !== after ? Math.min(60, Math.round((days * after * 2) / before) / 2) : days);
/** The same working time; what else differs does not matter for the hours of a day. */
export const sameWork = (a: ContractTerms, b: ContractTerms) => key(a) === key(b);
export const sameContract = (a: ContractTerms, b: ContractTerms) => sameWork(a, b) && sameVacation(a, b);

/** Which contract applies on a day: days with the same number have the same one. */
export function contractNo(emp: Employment, date: ISODate): number {
  const i = (emp.earlier ?? []).findIndex((e) => date <= e.until);
  return i < 0 ? (emp.earlier?.length ?? 0) : i;
}

/** Earlier contracts stored before they had vacation days of their own keep the ones they were counted with. */
export const withVacationDays = (earlier: Employment['earlier'], days: number): NonNullable<Employment['earlier']> => (earlier ?? []).map((e) => (e.vacationDaysPerYear === undefined ? { ...e, vacationDaysPerYear: days } : e));

/**
 * `next` applies from a day on and replaces every contract that begins on that day or later; the time before keeps the
 * contracts it had. From the hire date on there is no time before.
 */
export function changeFrom(before: Employment, next: Employment, from: ISODate): Employment {
  const earlier = withVacationDays(before.earlier, before.vacationDaysPerYear).filter((e) => e.until < from);
  const lastDay = addDays(from, -1);
  if (!(next.startDate && from <= next.startDate) && earlier.at(-1)?.until !== lastDay) earlier.push({ ...termsOf(agreedOn(before, lastDay)), until: lastDay });
  return { ...next, earlier: earlier.length ? earlier : undefined };
}

/** First days of the contracts that a new one from this day on would replace. */
export function replacedBy(emp: Pick<Employment, 'earlier'>, from: ISODate): ISODate[] {
  return (emp.earlier ?? []).map((e) => addDays(e.until, 1)).filter((d) => d >= from);
}

const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
/** "Mo–Fr" or "Sa, So". */
export function describeDays(workDays: number[]): string {
  const days = [...workDays].sort();
  const run = days.length > 2 && days.every((d, i) => d === days[0] + i);
  return run ? `${DAYS[days[0] - 1]}–${DAYS[days[days.length - 1] - 1]}` : days.map((d) => DAYS[d - 1]).join(', ');
}
export const describeWeeks = (w: Pick<TwoWeeks, 'first' | 'second'>): string => `abwechselnd ${[w.first, w.second].map((h) => describeDayHours(daysOfWeek(h), h)).join(' und ')}`;

/** "38:30 h, Mo–Fr, Gleitzeit" or "38:30 h, Mo–Do 8:30, Fr 4:30", with the vacation days when they differ from those of `other`. */
export function describeContract(t: ContractTerms, other?: ContractTerms): string {
  const called = !t.weeklyMinutes && t.targetMode === 'plan'; // comes when needed: no week, no days
  return [called ? 'nach Bedarf' : `${formatMinutes(t.weeklyMinutes)} h${t.weeks ? ' im Schnitt' : ''}`, called ? null : t.weeks ? describeWeeks(t.weeks) : t.dailyPattern && t.targetMode !== 'plan' ? describeDayHours(t.workDays, t.dailyPattern) : describeDays(t.workDays), t.gleitzeit && 'Gleitzeit', t.readinessWeekMinutes && `Arbeitsbereitschaft bis ${formatMinutes(t.readinessWeekMinutes)} h`, t.averagingWeekMinutes && `Durchrechnung bis ${formatMinutes(t.averagingWeekMinutes)} h`, t.allIn && 'All-in', !called && t.targetMode === 'plan' && 'Soll aus Dienstplan', other && !sameVacation(t, other) && `${String(t.vacationDaysPerYear).replace('.', ',')} Urlaubstage`].filter(Boolean).join(', ');
}

/** The week that is normal with readiness in most collective agreements. */
export const READINESS_WEEK = 2880;
/** Weeks that can be normal with averaged hours: up to 48 hours, up to 50 over eight weeks (§ 4 Abs 6 AZG). */
export const AVERAGING = { min: 2280, max: 3000, usual: 2700 };
export const AVERAGING_HINT = 'Steht im Kollektivvertrag oder in der Betriebsvereinbarung, höchstens 48, über acht Wochen 50. Bis dahin und bis 9 h am Tag (bei vier Arbeitstagen 10 h) entstehen keine Überstunden, das Plus bleibt am Zeitkonto.';
/** Hours of that week as typed, null when that cannot be. */
export const averagingMinutes = (text: string): number | null => ((m) => (m !== null && m >= AVERAGING.min && m <= AVERAGING.max ? m : null))(parseHours(text));

const ownWeek = (c: Pick<Employment, 'readinessWeekMinutes' | 'averagingWeekMinutes'>) => c.readinessWeekMinutes ?? c.averagingWeekMinutes ?? 0;
/**
 * Minutes a week that are agreed in the contract and still count as overtime, because the company's week is shorter than
 * 40 hours. With 40 hours it is the law and nothing to wonder about.
 */
export function beyondWeek(c: Pick<Employment, 'weeklyMinutes' | 'allIn' | 'azgExempt' | 'gleitzeit' | 'recordsTime' | 'readinessWeekMinutes' | 'averagingWeekMinutes'>, rules: Pick<OrgRules, 'overtimeThresholdWeeklyMinutes' | 'overtimeAccount'>): number {
  if (c.allIn || c.azgExempt || c.recordsTime === false || rules.overtimeThresholdWeeklyMinutes >= 2400) return 0;
  // flexitime: normal hours reach further once overtime is settled
  if (c.gleitzeit && rules.overtimeAccount) return 0;
  return Math.max(0, c.weeklyMinutes - Math.max(rules.overtimeThresholdWeeklyMinutes, ownWeek(c)));
}
export const beyondText = (c: Parameters<typeof beyondWeek>[0], rules: Parameters<typeof beyondWeek>[1]) =>
  `Der Vertrag hat ${formatMinutes(c.weeklyMinutes)} h pro Woche, Überstunden beginnen ${ownWeek(c) ? '' : 'bei euch '}nach ${formatMinutes(Math.max(rules.overtimeThresholdWeeklyMinutes, ownWeek(c)))} h. In jeder vollen Woche entstehen deshalb ${formatMinutes(beyondWeek(c, rules))} h Überstunden.`;
