import { inFirstWeek, termsOfWeeks } from './contract';
import { dayTexts, type DayHours, type DayTexts } from './day-hours';
import { formatHoursInput, parseHours } from './hours';
import { addDays } from './time';
import type { ISODate, TwoWeeks } from './types';

/** Two weeks in turn as somebody types them; the field of a free day is empty. */
export interface TurnTexts {
  first: DayTexts;
  second: DayTexts;
  /** A Monday of a first week, see startWith. */
  since: ISODate;
}

const MONDAY = '2024-01-01';
/** Whether the week of a day is a first one. */
export const isFirst = (t: TurnTexts, day: ISODate): boolean => inFirstWeek({ since: t.since, first: {}, second: {} }, day);
/** Lets the week of a day be a first one, or a second one. Always by the same Mondays, so a contract that nobody changes stays what it is. */
export const startWith = (t: TurnTexts, day: ISODate, first: boolean): TurnTexts => ({ ...t, since: isFirst({ ...t, since: MONDAY }, day) === first ? MONDAY : addDays(MONDAY, 7) });
/** Longest day that can be entered. */
const MOST = 720;

/** To begin with, the last day of the week is free every other week. Full time mostly works nine hours from Monday to Thursday then. */
export function beginTurn(workDays: number[], weeklyMinutes: number | null, day: ISODate): TurnTexts {
  const days = [...workDays].sort();
  const last = days.at(-1);
  const total = (weeklyMinutes ?? 0) * 2;
  const often = days.length * 2 - 1;
  const long = days.join() === '1,2,3,4,5' && weeklyMinutes! >= 2280 && weeklyMinutes! <= 2400 ? 540 : Math.round(total / often / 5) * 5;
  const texts = (list: number[]) => Object.fromEntries(list.map((d) => [d, total ? formatHoursInput(d === last ? total - long * (often - 1) : long) : '']));
  return startWith({ first: texts(days), second: texts(days.slice(0, -1)), since: MONDAY }, day, true);
}

export const turnTexts = (weeks: TwoWeeks): TurnTexts => startWith({ first: dayTexts(weeks.first) ?? {}, second: dayTexts(weeks.second) ?? {}, since: MONDAY }, weeks.since, true);

function readWeek(texts: DayTexts): { hours: DayHours; sum: number; wrong: number | null } {
  const hours: DayHours = {};
  let wrong: number | null = null;
  for (const d of [1, 2, 3, 4, 5, 6, 7]) {
    if (!texts[d]?.trim()) continue;
    const minutes = parseHours(texts[d]);
    if (minutes === null || minutes > MOST) wrong ??= d;
    else if (minutes) hours[d] = minutes;
  }
  return { hours, sum: Object.values(hours).reduce<number>((n, m) => n + m!, 0), wrong };
}

/** Reads what stands in the fields. `weeks` is null while a field cannot be read (`day`) or a week has no day of work. */
export function readTurn(texts: TurnTexts): { weeks: TwoWeeks | null; weeklyMinutes: number; workDays: number[]; first: number; second: number; wrong: 'first' | 'second' | null; day: number | null } {
  const [first, second] = [readWeek(texts.first), readWeek(texts.second)];
  const bad = (w: typeof first) => w.wrong !== null || !w.sum;
  const wrong = bad(first) ? 'first' : bad(second) ? 'second' : null;
  const hours = { first: first.hours, second: second.hours };
  return { weeks: wrong ? null : { since: texts.since, ...hours }, ...termsOfWeeks(hours), first: first.sum, second: second.sum, wrong, day: wrong && { first, second }[wrong].wrong };
}
