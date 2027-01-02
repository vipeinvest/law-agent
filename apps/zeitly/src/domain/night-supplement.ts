/** The night supplement of hotels and restaurants for one shift by the clock on the wall; for bookings see allowances.ts. */
export interface NightShare {
  /** Work between 0 and 2, 2 and 4, 4 and 6. */
  spans: [boolean, boolean, boolean];
  /** Sixths of the whole supplement. */
  sixths: number;
  /** Work began at five or later: a sixth, or nothing from half past five on. */
  late: boolean;
}
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const DAY = 1440;

/** `start` and `end` as "17:00"; an end before the start is on the next day. Null when that makes more than 16 hours. */
export function nightShare(start: string, end: string): NightShare | null {
  const from = minutes(start);
  const to = minutes(end) + (minutes(end) <= from ? DAY : 0);
  if (to - from > 16 * 60) return null;
  const midnight = from < 360 ? 0 : DAY;
  const spans = [0, 120, 240].map((s) => Math.min(to, midnight + s + 120) > Math.max(from, midnight + s)) as NightShare['spans'];
  const late = midnight === 0 && from >= 300;
  return { spans, sixths: late ? (from < 330 ? 1 : 0) : spans.filter(Boolean).length * 2, late };
}

export const shareOf = (sixths: number, whole: number): number => Math.round((whole * sixths * 100) / 6) / 100;
