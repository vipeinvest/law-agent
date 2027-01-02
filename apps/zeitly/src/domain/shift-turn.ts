import type { ISODate } from './types';

/** Early, late and night in turn: who works the same shifts in a week, and whose shifts they have in the weeks after it. */
export interface WeekShift {
  userId: string;
  date: ISODate;
  start: string;
  end: string;
}
export interface ShiftGroup {
  /** The shift they have on most days. */
  start: string;
  end: string;
  /** Those with the most shifts first. */
  people: string[];
  /** Whose weeks can be taken over as they are: neither part-time nor away for a day. */
  places: string[];
  /** Part-time people work on these days of the week, whatever shift it is. */
  days: Record<string, ISODate[]>;
  /** Another group begins when this one ends, or the other way round. */
  follows: boolean;
  /** Works between midnight and five. */
  night: boolean;
}

const DAY = 1440;
const minute = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** From one time to the next on the clock, the shorter way round. */
const apart = (a: string, b: string) => ((d) => Math.min(d, DAY - d))((minute(a) - minute(b) + DAY) % DAY);
const HANDOVER = 30;
const SAME = 180;

/** Fewer hours a week than that share of somebody else's contract is part-time. */
const PART_TIME = 0.9;

/**
 * The groups of a week, the earliest first. People who have early and late shifts in the same week belong to none.
 * `weekly`: minutes of the contracts; `away`: an approved day off, on which a shift is missing.
 */
export function groupsInWeek(shifts: WeekShift[], { weekly = {}, away = () => false }: { weekly?: Record<string, number>; away?: (userId: string, date: ISODate) => boolean } = {}): ShiftGroup[] {
  const weeks = new Map<string, WeekShift[]>();
  for (const s of shifts) weeks.set(s.userId, [...(weeks.get(s.userId) ?? []), s]);
  const people = [...weeks].flatMap(([userId, own]) => {
    const count = new Map<string, number>();
    for (const s of own) count.set(`${s.start} ${s.end}`, (count.get(`${s.start} ${s.end}`) ?? 0) + 1);
    const [start, end] = [...count].reduce((a, b) => (b[1] > a[1] ? b : a))[0].split(' ');
    return own.some((s) => apart(s.start, start) > SAME) ? [] : [{ userId, start, end, dates: [...new Set(own.map((s) => s.date))].sort(), has: new Set(own.map((s) => `${s.date} ${s.start} ${s.end}`)) }];
  });
  const groups: Array<{ start: string; end: string; has: Set<string>; of: typeof people }> = [];
  // the fullest weeks first: a week with a day off is a part of one of them
  for (const p of [...people].sort((a, b) => b.has.size - a.has.size)) {
    const g = groups.find((x) => [...p.has].every((k) => x.has.has(k)));
    if (!g) groups.push({ start: p.start, end: p.end, has: p.has, of: [p] });
    else g.of.push(p);
  }
  const sorted = groups.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const takesOver = (a: { end: string }, b: { start: string }) => apart(a.end, b.start) <= HANDOVER;
  return sorted.map((g) => {
    const [most] = g.of;
    const missing = (p: typeof most) => most.dates.filter((d) => !p.dates.includes(d) && away(p.userId, d));
    const isPart = (p: typeof most) => p.has.size < most.has.size && (weekly[p.userId] ?? 0) < (weekly[most.userId] ?? 0) * PART_TIME;
    return {
      start: g.start,
      end: g.end,
      people: g.of.map((p) => p.userId),
      places: g.of.filter((p) => p === most || (!isPart(p) && !missing(p).length)).map((p) => p.userId),
      days: Object.fromEntries(g.of.filter(isPart).map((p) => [p.userId, [...p.dates, ...missing(p)].sort()])),
      follows: sorted.some((x) => x !== g && (takesOver(x, g) || takesOver(g, x))),
      night: g.end <= g.start ? g.end > '00:00' : g.start < '05:00',
    };
  });
}

/** Part-time people get only the shifts of these days, by person. */
export const ownDays = (groups: ShiftGroup[]): Record<string, ISODate[]> => Object.assign({}, ...groups.map((g) => g.days));

/**
 * Whose shifts of the planned week everybody has `weeks` later, when each group moves on to the next one in the list
 * (`back`: to the one before). Whoever is in `noNight` leaves out the groups of the night.
 */
export function inTurn(groups: ShiftGroup[], weeks: number, { back = false, noNight = new Set() }: { back?: boolean; noNight?: Set<string> } = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const order = back ? [...groups].reverse() : groups;
  for (const [i, g] of order.entries()) {
    const full = g.people.filter((id) => !g.days[id]);
    for (const userId of g.people) {
      const mine = noNight.has(userId) ? order.filter((x) => !x.night) : order;
      if (mine.length + (mine.includes(g) ? 0 : 1) < 2 || !mine.length) continue;
      // from a night that is left out it goes on with what comes after it
      const at = mine.includes(g) ? mine.indexOf(g) + weeks : mine.filter((x) => order.indexOf(x) < i).length + weeks - 1;
      const to = mine[at % mine.length];
      // one place for each; those with the most shifts are for one person only, and part-time people look at their days
      const place = full.indexOf(userId);
      const own = to === g && (g.places.includes(userId) || g.days[userId]);
      out[userId] = own ? userId : to.places[place < 0 ? to.places.length - 1 : Math.min(place, to.places.length - 1)];
    }
  }
  return out;
}
