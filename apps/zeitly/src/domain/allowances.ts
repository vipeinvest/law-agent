import { shareOf } from './night-supplement';
import { z } from 'zod';
import { workedWithin } from './breaks';
import { clockTime } from './fields';
import { currentPlace, placeLabel, placeSchema, type Places } from './places';
import { longestPause } from './pauses';
import { fmtAmount, PAY_UNITS } from './pay-items';
import { formatHoursInput } from './hours';
import { addDays, isoWeekday, localDateTimeToInstant, minutesBetween, nightOverlapMinutes, toISODate } from './time';
import type { DayResult, ISODate, TimeEntry } from './types';
import { isTravel } from './types';

/** Whether a percentage for the costs makes sense: for hours of work. */
export const costsMore = (r: { kind: string; unit: string }): boolean => r.unit === 'h' && r.kind !== 'oncall';

/** An allowance that follows from the records: so much for each day of a kind. One that was changed is there twice, each with its first month. */
export const allowanceSchema = z
  .object({
    id: z.string().uuid(),
    /** The first month it applies to like this. */
    from: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/),
    label: z.string().trim().min(1).max(80),
    code: z.string().trim().max(20),
    /** `hospitality`: the night supplement of hotels and restaurants, in parts for the hours from midnight to six. */
    kind: z.enum(['place', 'oncall', 'night', 'work', 'split', 'hospitality', 'hours']),
    /** Only for `hours`: work between these times, also over midnight; a night shift is one day. */
    window: z.object({ start: clockTime, end: clockTime }).refine((w) => w.start !== w.end).nullish(),
    /** Only for `hours`: the shift lies there for at least half of its time, like a second or third shift; a day shift that reaches into it does not count. */
    mostly: z.literal(true).optional(),
    /** Only for `split`: the day is interrupted for at least so many minutes. Agreements differ: an hour and a half in care, three hours in hotels. */
    gapMinutes: z.number().int().min(30).max(720).optional(),
    /** Only for `place`. */
    place: placeSchema.nullable(),
    /** The day needs at least so many minutes of this kind. */
    minMinutes: z.number().int().min(0).max(1440),
    /** And at most so many: one step of several, like "more than three to nine hours". */
    maxMinutes: z.number().int().min(1).max(1440).optional(),
    /** Which days count: all, Monday to Friday without holidays, the others, only Saturdays that are no holiday, or only Sundays and holidays. */
    days: z.enum(['all', 'workdays', 'off', 'saturday', 'sunday']),
    /** What payroll is told: the number of days, their hours, or an amount for each day. */
    unit: z.enum(['st', 'd', 'h', 'eur']),
    amount: z.number().min(0.01).max(10_000).nullable(),
    departmentId: z.string().uuid().nullable(),
    /** Only for hours of work: what they cost on top of the cost rate, in percent. Payroll is not told. */
    percent: z.number().min(0.01).max(500).optional(),
    /** The amount is for a whole day away; every hour begun brings a twelfth of it, by calendar day, like the day allowance of drivers. */
    twelfths: z.literal(true).optional(),
  })
  .refine((r) => (r.kind === 'place') === (r.place !== null))
  .refine((r) => (r.unit === 'eur') === (r.amount !== null))
  .refine((r) => r.percent === undefined || costsMore(r))
  .refine((r) => (r.kind === 'hours') === !!r.window)
  .refine((r) => !r.mostly || r.kind === 'hours')
  .refine((r) => (r.kind === 'split') === (r.gapMinutes !== undefined) && (r.kind !== 'split' || r.unit !== 'h'))
  .refine((r) => !r.twelfths || (r.unit === 'eur' && (r.kind === 'place' || r.kind === 'work') && r.maxMinutes === undefined))
  .refine((r) => r.maxMinutes === undefined || (r.kind !== 'hospitality' && r.maxMinutes >= r.minMinutes))
  .refine((r) => r.kind !== 'hospitality' || (r.unit === 'eur' && !r.minMinutes && r.days === 'all'));
export type Allowance = z.infer<typeof allowanceSchema>;
export const MAX_ALLOWANCES = 30;
export const allowancesSchema = z.array(allowanceSchema).max(600).refine((all) => new Set(all.map((r) => r.id)).size <= MAX_ALLOWANCES && new Set(all.map((r) => `${r.id} ${r.from}`)).size === all.length);

export function allowancesOf(settings: Record<string, unknown> | null | undefined): Allowance[] {
  const p = allowancesSchema.safeParse(settings?.allowances);
  return p.success ? p.data : [];
}

/** As they apply in a month ("2026-04"); without one as they were set last. */
export function allowancesIn(all: Allowance[], month = '9999-12'): Allowance[] {
  const out = new Map<string, Allowance>();
  for (const r of all) if (r.from <= month && r.from >= (out.get(r.id)?.from ?? '')) out.set(r.id, r);
  return [...out.values()];
}

/** With a new or changed one: the months before its first keep what applied to them. */
export const withAllowance = (all: Allowance[], rule: Allowance): Allowance[] => [...all.filter((r) => r.id !== rule.id || r.from < rule.from), rule];

export const NIGHT_SUPPLEMENT = 'Nachtarbeitszuschlag';
const between = (label: string, start: string, end: string, days: Allowance['days'] = 'all'): Omit<Allowance, 'id' | 'from'> => ({ label, code: '', kind: 'hours', place: null, window: { start, end }, minMinutes: 0, days, unit: 'h', amount: null, departmentId: null });
const away = (label: string, minMinutes: number, maxMinutes?: number): Omit<Allowance, 'id' | 'from'> => ({ label, code: '', kind: 'place', place: 'field', minMinutes, ...(maxMinutes && { maxMinutes }), days: 'all', unit: 'd', amount: null, departmentId: null });
/** What drivers are paid for being on the road: how much for a whole day is in the wage table of the year. */
export const dailyAllowance = (amount: number): Omit<Allowance, 'id' | 'from'> => ({ label: 'Taggeld', code: '', kind: 'place', place: 'field', minMinutes: 181, days: 'all', unit: 'eur', amount, twelfths: true, departmentId: null });
/** What the collective agreements of some trades pay by the clock, to be entered at once. How much it is the payroll program knows. */
export const TRADES: Record<string, Array<Omit<Allowance, 'id' | 'from'>>> = {
  Handel: [between('Mo–Fr 18:30 bis 20 Uhr', '18:30', '20:00', 'workdays'), between('Mo–Fr ab 20 Uhr', '20:00', '00:00', 'workdays'), between('Samstag 13 bis 18 Uhr', '13:00', '18:00', 'saturday')],
  // whoever goes home every day; with a night away it is a journey
  Bau: [away('Taggeld, mehr als 3 bis 9 Stunden', 181, 540), away('Taggeld, mehr als 9 Stunden', 541)],
  // where both meet only the higher one is due, which is the night
  Pflege: [between('Nacht 22 bis 6 Uhr', '22:00', '06:00'), between('Sonntag und Feiertag 6 bis 22 Uhr', '06:00', '22:00', 'sunday')],
  // whoever works by day until four has no second shift; the night counts for everybody
  Metall: [{ ...between('Zweite Schicht 14 bis 22 Uhr', '14:00', '22:00'), mostly: true }, between('Dritte Schicht und Nacht 22 bis 6 Uhr', '22:00', '06:00')],
  // Sundays and large shops have surcharges of their own, which depend on the station
  Tankstelle: [between('Nachtzulage 22 bis 6 Uhr', '22:00', '06:00')],
  Bäckerei: [between('Nacht 20 bis 4 Uhr', '20:00', '04:00'), between('Früh 4 bis 6 Uhr', '04:00', '06:00')],
};

export type Day = Pick<DayResult, 'date' | 'weekday' | 'holidayFactor' | 'workedMinutes' | 'oncallMinutes' | 'nightMinutes' | 'locations' | 'entries'>;
type Timed = TimeEntry & { startAt: string; endAt: string };

/** Two parts of one night on call are no further apart than a day and the hour of the clock change. */
const NIGHT_MINUTES = 25 * 60;

/** A night that was booked in two parts, for midnight or around a call-out, belongs to the day it began, as in the on-call plan. */
function joinNights(days: Day[], kind: 'oncall' | 'night', tz: string): Day[] {
  const field = kind === 'oncall' ? 'oncallMinutes' : 'nightMinutes';
  const isOwn = (e: TimeEntry) => (e.type === 'oncall') === (kind === 'oncall');
  const timed = (d: Day) => d.entries.filter((e): e is Timed => !!e.startAt && !!e.endAt).sort((a, b) => a.startAt.localeCompare(b.startAt));
  const out = days.map((d) => ({ ...d }));
  for (let i = 1; i < out.length; i++) {
    const [before, day] = [out[i - 1], out[i]];
    if (!day[field] || !before[field] || addDays(before.date, 1) !== day.date) continue;
    const parts = timed(before).filter(isOwn).map((e) => ({ since: e.startAt, end: e.endAt, joined: false }));
    const others = [...timed(before), ...timed(day)].filter((e) => !isOwn(e));
    const own = timed(day).filter(isOwn);
    const goesOn = own.length > 0 && own.every((e) => {
      const from = parts.find((p) => {
        const gap = minutesBetween(p.end, e.startAt);
        if (gap < 0 || minutesBetween(p.since, e.endAt) > NIGHT_MINUTES) return false;
        // on call right after a night that was already whole is the next duty
        if (gap <= 1) return p.joined || toISODate(new Date(new Date(p.end).getTime() - 60_000), tz) === before.date;
        return kind === 'oncall' && others.some((w) => minutesBetween(w.startAt, p.end) >= -1 && minutesBetween(e.startAt, w.endAt) >= -1);
      });
      if (from) parts.push({ since: from.since, end: e.endAt, joined: true });
      return !!from;
    });
    if (goesOn) [before[field], day[field]] = [before[field] + day[field], 0];
  }
  return out;
}

/** What else is needed to count: how the company works, and the days before and after the month for nights across its edge. */
export interface Counting {
  tz: string;
  travelIsWork: boolean;
  /** The days on which the person was in the department. */
  counts: (date: ISODate) => boolean;
  holidayFactor: (date: ISODate) => number;
  /** Journeys the person has entered: their hours are paid there, by day in EUR; null when the office decides about them. */
  journeys?: Array<{ from: string; to: string; paid: Record<ISODate, number> | null }>;
  before?: Day;
  after?: Day;
  /** The month is the last one of the person: what goes on after its end is paid with it. */
  leaves?: boolean;
}

/** Times as they are shown: a clock stopped at 00:00:40 says 00:00. */
const wholeMinute = (at: string) => new Date(Math.floor(Date.parse(at) / 60_000) * 60_000).toISOString();
const workOf = (d: Day, travelIsWork: boolean) =>
  d.entries.flatMap((e) =>
    (e.type === 'work' || (isTravel(e.type) && travelIsWork)) && e.startAt && e.endAt
      ? [{ startAt: wholeMinute(e.startAt), endAt: wholeMinute(e.endAt), breaks: (e.breaks ?? []).map((b) => ({ start: wholeMinute(b.start), end: wholeMinute(b.end) })), breakMinutes: Math.max(0, e.breakMinutes || 0) }]
      : [],
  );

const fmtPercent = (n: number) => `${String(n).replace('.', ',')} %`;

const SPANS = [['00:00', '02:00'], ['02:00', '04:00'], ['04:00', '06:00']] as const;
/**
 * Share of the night supplement in the collective agreement of hotels and restaurants (part XV): a third for each of
 * the spans 0 to 2, 2 to 4 and 4 to 6 in which there is work, however short; a sixth when work begins at five or later,
 * nothing from half past five on. Each night with the day it was booked on. Breaks count as work when only their length
 * is known, not when they were.
 */
function hospitalityNights(days: Day[], { tz, travelIsWork }: Counting): Array<{ day: ISODate; sixths: number }> {
  const nights = new Map<ISODate, { day: ISODate; spans: Set<string>; from: string }>();
  for (const d of days) for (const e of workOf(d, travelIsWork)) {
    for (let night = toISODate(e.startAt, tz); night <= toISODate(e.endAt, tz); night = addDays(night, 1)) {
      const midnight = localDateTimeToInstant(night, '00:00', tz);
      // two o'clock comes twice when the clocks go back: the first time counts
      const second = new Date(Date.parse(midnight) + 7_200_000).toISOString();
      const at = (time: string) => (time === '02:00' ? second : localDateTimeToInstant(night, time, tz));
      const worked = SPANS.filter(([a, b]) => workedWithin(e, (from, to) => Math.max(0, minutesBetween(from > at(a) ? from : at(a), to < at(b) ? to : at(b)))) > 0);
      if (!worked.length) continue;
      const known = nights.get(night);
      nights.set(night, { day: known?.day ?? d.date, spans: new Set([...(known?.spans ?? []), ...worked.map(([a]) => a)]), from: known && known.from < e.startAt ? known.from : e.startAt });
    }
  }
  return [...nights].flatMap(([night, { day, spans, from }]) => {
    const late = (time: string) => from >= localDateTimeToInstant(night, time, tz);
    const sixths = late('05:30') ? 0 : late('05:00') ? 1 : spans.size * 2;
    return sixths ? [{ day, sixths }] : [];
  });
}

/** Half days off that the company gives, like 24 December, are no holidays. */
function onDay(r: Allowance, weekday: number, holidayFactor: number): boolean {
  const holiday = holidayFactor >= 1;
  if (r.days === 'saturday') return weekday === 6 && !holiday;
  if (r.days === 'sunday') return weekday === 7 || holiday;
  return r.days === 'all' || (weekday > 5 || holiday) === (r.days === 'off');
}

/** Whoever is away for longer than this begins another shift. */
const SHIFT_GAP = 180;
/** Only the bookings of shifts that lie in the hours of the allowance for at least half of their time. */
function mostlyWithin(r: Allowance, days: Day[], tz: string): Day[] {
  const { start, end } = r.window!;
  const shifts: Array<{ to: string; all: number; within: number; of: Set<TimeEntry> }> = [];
  const timed = days.flatMap((d) => d.entries).filter((e): e is Timed => (e.type === 'work' || isTravel(e.type)) && !!e.startAt && !!e.endAt);
  for (const e of timed.sort((a, b) => a.startAt.localeCompare(b.startAt))) {
    let shift = shifts[shifts.length - 1];
    if (!shift || minutesBetween(shift.to, e.startAt) >= SHIFT_GAP) shifts.push((shift = { to: e.endAt, all: 0, within: 0, of: new Set() }));
    shift.to = e.endAt > shift.to ? e.endAt : shift.to;
    shift.all += workedWithin(e, minutesBetween);
    shift.within += workedWithin(e, (a, b) => nightOverlapMinutes(a, b, start, end, tz));
    shift.of.add(e);
  }
  const counts = new Set(shifts.filter((s) => s.within * 2 >= s.all).flatMap((s) => [...s.of]));
  return days.map((d) => ({ ...d, entries: d.entries.filter((e) => counts.has(e)) }));
}

/** Work of the shifts of a day between two times. Which day of the week an hour belongs to says the calendar, also after midnight. */
function windowMinutes(r: Allowance, d: Day, { tz, travelIsWork, holidayFactor }: Counting): number {
  const w = r.window!;
  let sum = 0;
  for (const e of workOf(d, travelIsWork)) {
    let left = Math.max(0, minutesBetween(e.startAt, e.endAt) - e.breakMinutes); // a break of which only the length is known
    for (let day = toISODate(e.startAt, tz); day <= toISODate(e.endAt, tz); day = addDays(day, 1)) {
      if (!onDay(r, isoWeekday(day), holidayFactor(day))) continue;
      const [from, to] = [localDateTimeToInstant(day, '00:00', tz), localDateTimeToInstant(addDays(day, 1), '00:00', tz)];
      const minutes = Math.min(left, workedWithin(e, (a, b) => {
        const [x, y] = [a > from ? a : from, b < to ? b : to];
        return y > x ? nightOverlapMinutes(x, y, w.start, w.end, tz) : 0;
      }));
      left -= minutes;
      sum += minutes;
    }
  }
  return Math.min(d.workedMinutes, sum); // a break that is taken off by itself
}

/** Whoever is back at the depot for longer than this sets out on another tour. */
const TOUR_GAP = 90;
/** What each calendar day brings in cents, a twelfth of the rate for every hour begun: away counts from leaving to coming back, with breaks and the way. */
function daysAway(r: Allowance, days: Day[], places: Places, c: Counting, left?: ISODate): Array<{ date: ISODate; cents: number }> {
  const tours: Array<{ from: string; to: string }> = [];
  let open = false;
  /** The end of a way between two places of work, which was booked on another one. */
  let onTheWay = '';
  const entries = days.flatMap((d) => d.entries).filter((e): e is Timed => (e.type === 'work' || isTravel(e.type)) && !!e.startAt && !!e.endAt);
  for (const e of entries.sort((a, b) => a.startAt.localeCompare(b.startAt))) {
    const [from, to] = [wholeMinute(e.startAt), wholeMinute(e.endAt)];
    const last = tours[tours.length - 1];
    if (r.kind === 'place' && !isAt(r, e.location, places)) {
      // not while the tour still runs in another booking, and the way between two customers belongs to it
      if (isTravel(e.type)) onTheWay = open && minutesBetween(last.to > onTheWay ? last.to : onTheWay, from) <= TOUR_GAP ? to : onTheWay;
      else if (!(last && from < last.to)) open = false;
    }
    else if (open && minutesBetween(last.to > onTheWay ? last.to : onTheWay, from) <= TOUR_GAP) last.to = to > last.to ? to : last.to;
    else open = tours.push({ from, to }) > 0;
  }
  const sum = new Map<ISODate, number>();
  for (const { from, to } of tours) {
    if (minutesBetween(from, to) < Math.max(1, r.minMinutes)) continue;
    for (let day = toISODate(from, c.tz); day <= toISODate(to, c.tz); day = addDays(day, 1)) {
      const [a, b] = [localDateTimeToInstant(day, '00:00', c.tz), localDateTimeToInstant(addDays(day, 1), '00:00', c.tz)];
      const [x, y] = [from > a ? from : a, to < b ? to : b];
      const during = (c.journeys ?? []).reduce((n, j) => n + Math.max(0, minutesBetween(j.from > x ? j.from : x, j.to < y ? j.to : y)), 0);
      const minutes = minutesBetween(x, y) - during;
      if (day === left && from >= a) continue; // begun when the person had left
      if (minutes > 0) sum.set(day, Math.min(12, (sum.get(day) ?? 0) + Math.ceil(minutes / 60)));
    }
  }
  const full = Math.round(r.amount! * 100);
  return [...sum].flatMap(([date, twelfths]) => {
    if (!onDay(r, isoWeekday(date), c.holidayFactor(date))) return [];
    // together with a journey never more than a full day
    const paid = (c.journeys ?? []).reduce((n, j) => n + (j.paid ? Math.round((j.paid[date] ?? 0) * 100) : isOn(j, date, c.tz) ? full : 0), 0);
    const cents = Math.min(Math.round((full * twelfths) / 12), full - paid);
    return cents > 0 ? [{ date, cents }] : [];
  });
}

const isOn = (j: { from: string; to: string }, date: ISODate, tz: string) => toISODate(j.from, tz) <= date && localDateTimeToInstant(date, '00:00', tz) < j.to;

/** Days that would count if it were known from when to when: only their length was entered. */
export function daysUntimed(r: Allowance, month: Day[], places: Places, counts: (date: ISODate) => boolean): ISODate[] {
  if (!r.twelfths) return [];
  return month.filter((d) => counts(d.date) && onDay(r, d.weekday, d.holidayFactor) && d.entries.some((e) => e.type === 'work' && !e.startAt && (e.durationMinutes ?? 0) >= r.minMinutes && (r.kind !== 'place' || isAt(r, e.location, places)))).map((d) => d.date);
}

/** A place keeps its earlier names in old bookings. */
function isAt(r: Allowance, location: string, places: Places): boolean {
  const at = r.place && currentPlace(places, r.place);
  return location === r.place || (!!at && currentPlace(places, location as never) === at);
}

/** Minutes of the day that count for this allowance; 0 when it does not count. */
function minutesOf(r: Allowance, d: Day, places: Places): number {
  // hours between two times were looked at one by one
  if (r.kind !== 'hours' && !onDay(r, d.weekday, d.holidayFactor)) return 0;
  if (r.kind === 'split' && longestPause(workOf(d, true).sort((a, b) => a.startAt.localeCompare(b.startAt))) < r.gapMinutes!) return 0;
  const minutes =
    r.kind === 'oncall' ? d.oncallMinutes
    : r.kind === 'night' || r.kind === 'hours' ? d.nightMinutes
    : r.kind === 'work' || r.kind === 'split' ? d.workedMinutes
    // the break that is taken off by itself is still in the hours of the places
    : Math.min(d.workedMinutes, Object.entries(d.locations).reduce((n, [l, m]) => n + (isAt(r, l, places) ? (m ?? 0) : 0), 0));
  return minutes >= Math.max(1, r.minMinutes) && minutes <= (r.maxMinutes ?? Infinity) ? minutes : 0;
}

/** Days, or nights, and quantity of a month. A night across the edge of the month belongs to the one in which it began. */
export function countAllowance(r: Allowance, month: Day[], places: Places, more: Partial<Counting> = {}): { days: number; qty: number } {
  const c: Counting = { tz: 'Europe/Vienna', travelIsWork: true, counts: () => true, holidayFactor: (date) => month.find((d) => d.date === date)?.holidayFactor ?? 0, ...more };
  const own = new Set(month.map((d) => d.date));
  const mine = (date: ISODate) => own.has(date) && c.counts(date);
  const days = [...(c.before ? [c.before] : []), ...month, ...(c.after ? [c.after] : [])];
  if (r.kind === 'hospitality') {
    const nights = hospitalityNights(days, c).filter((n) => mine(n.day));
    return { days: nights.length, qty: nights.reduce((n, { sixths }) => n + Math.round(shareOf(sixths, r.amount!) * 100), 0) / 100 };
  }
  if (r.twelfths) {
    const left = c.leaves && month.length ? addDays(month[month.length - 1].date, 1) : undefined;
    const away = daysAway(r, days, places, c, left).filter((d) => mine(d.date) || (d.date === left && c.counts(d.date)));
    return { days: away.length, qty: away.reduce((n, d) => n + d.cents, 0) / 100 };
  }
  const list =
    r.kind === 'hours' ? joinNights((r.mostly ? mostlyWithin(r, days, c.tz) : days).map((d) => ({ ...d, nightMinutes: windowMinutes(r, d, c) })), 'night', c.tz)
    : r.kind === 'oncall' || r.kind === 'night' ? joinNights(days, r.kind, c.tz)
    : month;
  const counted = list.filter((d) => mine(d.date)).map((d) => minutesOf(r, d, places)).filter((m) => m > 0);
  const n = counted.length;
  const qty = r.unit === 'eur' ? n * r.amount! : r.unit === 'h' ? counted.reduce((a, m) => a + m, 0) / 60 : n;
  return { days: n, qty: Math.round(qty * 100) / 100 };
}

/** Work of one shift or booking, to say what it costs. */
export type Piece = Pick<TimeEntry, 'date' | 'location'> & { startAt?: string | null; endAt?: string | null; breakMinutes: number; breaks?: TimeEntry['breaks']; /** The other bookings of the person around it: together they may be one shift. */ others?: Array<Omit<Piece, 'others'>> };
export interface PieceContext extends Pick<Counting, 'tz' | 'travelIsWork' | 'holidayFactor'> {
  /** What counts as night in this company. */
  night: { start: string; end: string };
  places: Places;
  /** The department of the person on that day. */
  department: string | null;
}
/** What the surcharges of the company add to a piece of work, as minutes at the normal rate: an hour with 50 % is 30. */
export function extraMinutes(all: Allowance[], e: Piece, c: PieceContext): number {
  const { startAt, endAt } = e;
  const rules = allowancesIn(all, e.date.slice(0, 7)).filter((r) => r.percent && costsMore(r) && (!r.departmentId || r.departmentId === c.department));
  if (!rules.length || !startAt || !endAt) return 0;
  const span = { startAt, endAt, breaks: e.breaks };
  const net = Math.max(0, workedWithin(span, minutesBetween) - (e.breakMinutes || 0));
  const day: Day = {
    date: e.date,
    weekday: isoWeekday(e.date),
    holidayFactor: c.holidayFactor(e.date),
    workedMinutes: net,
    oncallMinutes: 0,
    nightMinutes: Math.min(net, workedWithin(span, (a, b) => nightOverlapMinutes(a, b, c.night.start, c.night.end, c.tz))),
    locations: { [e.location]: net },
    entries: [{ ...e, type: 'work' } as TimeEntry],
  };
  const counting = { ...c, counts: () => true };
  const around = (e.others ?? []).map((x) => ({ ...x, type: 'work' }) as TimeEntry);
  const lies = (r: Allowance) => mostlyWithin(r, [{ ...day, entries: [...day.entries, ...around] }], c.tz)[0].entries.includes(day.entries[0]);
  return rules.reduce((n, r) => n + (minutesOf(r, r.kind === 'hours' ? { ...day, nightMinutes: windowMinutes(r, r.mostly && !lies(r) ? { ...day, entries: [] } : day, counting) } : day, c.places) * r.percent!) / 100, 0);
}

/** "je Tag im Außendienst ab 3 h, nur Sa, So und Feiertag" */
export function describeAllowance(r: Allowance, department?: string | null): string {
  if (r.kind === 'hospitality') return [`je Nacht im Gastgewerbe: ein Drittel je begonnenem Zeitfenster (0–2, 2–4, 4–6 Uhr), ${fmtAmount(r.amount!, 'eur')} für die ganze Nacht`, r.departmentId && `nur ${department ?? 'eine gelöschte Abteilung'}`].filter(Boolean).join(', ');
  const what = { place: `je Tag am Ort „${r.place ? placeLabel(r.place) : ''}“`, oncall: 'je Tag Rufbereitschaft', night: 'je Tag mit Nachtarbeit', work: 'je Arbeitstag', split: `je Tag mit geteiltem Dienst (Pause ab ${formatHoursInput(r.gapMinutes ?? 0)} h)`, hours: r.mostly ? `je Schicht, die mindestens zur Hälfte zwischen ${r.window?.start} und ${r.window?.end} Uhr liegt` : `je Tag mit Arbeit zwischen ${r.window?.start} und ${r.window?.end} Uhr` }[r.kind];
  // "from 3:01" is how "more than three hours" is stored
  const least = r.minMinutes <= 1 ? '' : r.minMinutes % 60 === 1 ? ` mit mehr als ${formatHoursInput(r.minMinutes - 1)} h` : ` ab ${formatHoursInput(r.minMinutes)} h`;
  const limits = least + (r.maxMinutes ? ` bis ${formatHoursInput(r.maxMinutes)} h` : '');
  return [
    what + (limits && `${limits}${r.kind === 'hours' ? ' in dieser Zeit' : ''}`),
    r.days === 'workdays' && 'nur Mo–Fr ohne Feiertage',
    r.days === 'saturday' && 'nur Samstag ohne Feiertage',
    r.days === 'off' && 'nur Sa, So und Feiertage',
    r.days === 'sunday' && 'nur Sonntag und Feiertage',
    r.departmentId && `nur ${department ?? 'eine gelöschte Abteilung'}`,
    r.twelfths ? `je angefangene Stunde ein Zwölftel von ${fmtAmount(r.amount!, 'eur')}` : r.unit === 'eur' ? `${fmtAmount(r.amount!, 'eur')} je Tag` : r.unit === 'h' ? `gemeldet werden die Stunden${r.mostly ? ' in dieser Zeit' : ''}` : `gemeldet wird die Zahl der Tage${r.unit === 'd' ? '' : ` (${PAY_UNITS[r.unit]})`}`,
    r.percent && `${fmtPercent(r.percent)} in den Kosten`,
  ].filter(Boolean).join(', ');
}
