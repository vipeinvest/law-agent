/** Minutes from the midnight the day begins with; beyond 1440 it is the next day. */
export interface Laid {
  from: number;
  to: number;
}
const DAY = 1440;
/** A part that begins before this hour may belong to the evening before. */
const NIGHT = 300;
export const minuteOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/**
 * When the parts of a day were, with the times as somebody writes them down: an evening goes on after midnight, and so
 * does the way home. The day begins after the longest time without work, however the parts are ordered; without a part
 * that crosses midnight only what begins at night can belong to the evening before.
 */
export function layDay(parts: Array<{ start: string; end: string }>): Laid[] {
  const all = parts.map((p) => ({ from: minuteOf(p.start), length: (minuteOf(p.end) - minuteOf(p.start) + DAY) % DAY }));
  const sorted = [...all].sort((a, b) => a.from - b.from);
  const gap = (i: number) => sorted[i].from - (i ? sorted[i - 1].from + sorted[i - 1].length : sorted[sorted.length - 1].from + sorted[sorted.length - 1].length - DAY);
  const first = sorted.reduce((best, _, i) => (gap(i) > gap(best) ? i : best), 0);
  const begin = sorted[first]?.from ?? 0;
  const moves = all.some((p) => p.from + p.length >= DAY) || all.every((p) => p.from >= begin || p.from < NIGHT);
  return all.map(({ from, length }) => ((start) => ({ from: start, to: start + length }))(moves && from < begin ? from + DAY : from));
}
