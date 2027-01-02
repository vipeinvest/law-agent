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
}
type Read<C> = Pick<PlanWeek<C>, 'table' | 'columns' | 'skip'>;
const NAMES = ['name', 'firstName', 'lastName'] as const;

/** Another week with the names and the left out lines somebody put right in the one that is shown. */
export function alike<C extends Partial<Record<(typeof NAMES)[number], number | null>>>(shown: Read<C>, now: Read<C>, other: Read<C>): Read<C> {
  const at = NAMES.flatMap((f) => shown.columns[f] ?? []);
  const key = (r: string[]) => JSON.stringify(at.map((c) => r[c]?.trim() ?? ''));
  const names = new Map(shown.table.rows.map((r, i) => [key(r), at.map((c) => now.table.rows[i]?.[c] ?? r[c])]));
  const out = new Map(shown.table.rows.map((r, i) => [key(r), now.skip.includes(i)]));
  return {
    table: { ...other.table, rows: other.table.rows.map((r) => r.map((c, i) => (at.includes(i) ? (names.get(key(r))?.[at.indexOf(i)] ?? c) : c))) },
    columns: other.table.headers.join('\n') === now.table.headers.join('\n') ? now.columns : other.columns,
    skip: other.table.rows.flatMap((r, i) => ((out.get(key(r)) ?? other.skip.includes(i)) ? [i] : [])),
  };
}

export const isOver = (w: { monday: ISODate }, today: ISODate): boolean => addDays(w.monday, 6) < today;
/** The week to show first: a whole one, as the days of work of new people are read from it. */
export function firstWeek(weeks: Array<{ monday: ISODate; full: boolean }>, today: ISODate): number {
  const at = [weeks.findIndex((w) => w.full && !isOver(w, today)), weeks.findIndex((w) => w.full), weeks.findIndex((w) => !isOver(w, today))].find((i) => i >= 0);
  return at ?? 0;
}
