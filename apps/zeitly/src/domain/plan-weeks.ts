import { addDays } from './time';
import type { ISODate } from './types';

/** One week of a plan for several, read like a plan of its own. */
export interface PlanWeek<C = Record<string, number | null | undefined>> {
  monday: ISODate;
  /** All seven days stand in the plan: at the ends of a month they do not. */
  full: boolean;
  table: { headers: string[]; rows: string[][] };
  columns: C;
  skip: number[];
  /** Nobody has a time in this week. */
  empty?: boolean;
  /** There is something, but nothing that could be read. */
  unread?: boolean;
}
type Read<C> = Pick<PlanWeek<C>, 'table' | 'columns' | 'skip'>;
const NAMES = ['name', 'firstName', 'lastName'] as const;

/** Another week with the names and the left out lines somebody put right in the one that is shown. */
export function alike<C extends Partial<Record<(typeof NAMES)[number], number | null>>>(shown: Read<C>, now: Read<C>, other: Read<C>): Read<C> {
  const at = NAMES.flatMap((f) => shown.columns[f] ?? []);
  // "Anna" twice: the first and the second one, as long as both weeks have both
  const keys = (rows: string[][]) => {
    const all = rows.map((r) => JSON.stringify(at.map((c) => r[c]?.trim() ?? '')));
    const count = new Map<string, number>();
    const nth = all.map((k) => (count.set(k, (count.get(k) ?? 0) + 1), count.get(k)!));
    return all.map((k, i) => `${k} ${nth[i]}/${count.get(k)}`);
  };
  const [here, there] = [keys(shown.table.rows), keys(other.table.rows)];
  const names = new Map(shown.table.rows.map((r, i) => [here[i], at.map((c) => now.table.rows[i]?.[c] ?? r[c])]));
  // only what somebody changed: whoever has no time in this week may have one in the others
  const out = new Map(here.flatMap((k, i) => (now.skip.includes(i) !== shown.skip.includes(i) ? [[k, now.skip.includes(i)] as const] : [])));
  return {
    table: { ...other.table, rows: other.table.rows.map((r, n) => r.map((c, i) => (at.includes(i) ? (names.get(there[n])?.[at.indexOf(i)] ?? c) : c))) },
    columns: other.table.headers.join('\n') === now.table.headers.join('\n') ? now.columns : other.columns,
    skip: other.table.rows.flatMap((_, i) => ((out.get(there[i]) ?? other.skip.includes(i)) ? [i] : [])),
  };
}

export const isOver = (w: { monday: ISODate }, today: ISODate): boolean => addDays(w.monday, 6) < today;
/** The week to show first: a whole one, as the days of work of new people are read from it. */
export function firstWeek(weeks: Array<{ monday: ISODate; full: boolean; empty?: boolean }>, today: ISODate): number {
  const find = (fits: (w: (typeof weeks)[number]) => boolean) => weeks.findIndex((w) => !w.empty && fits(w));
  const at = [find((w) => w.full && !isOver(w, today)), find((w) => w.full), find((w) => !isOver(w, today)), find(() => true)].find((i) => i >= 0);
  return at ?? 0;
}

/** "Mi Urlaub, Fr krank": understood, and entered elsewhere. */
export const onlyAway = (open: string): boolean => open.split(/, (?=(?:Mo|Di|Mi|Do|Fr|Sa|So)\b)/).every((p) => /^\S+ (?:Urlaub|krank|Krankenstand|ZA|Zeitausgleich|Feiertag|Berufsschule.*)$/i.test(p));
