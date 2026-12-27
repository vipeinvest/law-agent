import { z } from 'zod';
import { workedWithin } from './breaks';
import { clockTime } from './fields';
import { currentPlace, placeLabel, placeSchema, type Places } from './places';
import { fmtAmount, PAY_UNITS } from './pay-items';
import { formatHoursInput } from './hours';
import { addDays, isoWeekday, localDateTimeToInstant, minutesBetween, nightOverlapMinutes, toISODate } from './time';
import type { DayResult, ISODate, TimeEntry } from './types';

/** An allowance that follows from the records: so much for each day of a kind. One that was changed is there twice, each with its first month. */
export const allowanceSchema = z
  .object({
    id: z.string().uuid(),
    /** The first month it applies to like this. */
    from: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/),
    label: z.string().trim().min(1).max(80),
    code: z.string().trim().max(20),
    /** `hospitality`: the night supplement of hotels and restaurants, in parts for the hours from midnight to six. */
    kind: z.enum(['place', 'oncall', 'night', 'work', 'hospitality', 'hours']),
    /** Only for `hours`: work between these times, also over midnight; each hour belongs to its day in the calendar. */
    window: z.object({ start: clockTime, end: clockTime }).refine((w) => w.start !== w.end).nullish(),
    /** Only for `place`. */
    place: placeSchema.nullable(),
    /** The day needs at least so many minutes of this kind. */
    minMinutes: z.number().int().min(0).max(1440),
    /** Which days count: all, Monday to Friday without holidays, the others, or only Saturdays that are no holiday. */
    days: z.enum(['all', 'workdays', 'off', 'saturday']),
    /** What payroll is told: the number of days, their hours, or an amount for each day. */
    unit: z.enum(['st', 'd', 'h', 'eur']),
    amount: z.number().min(0.01).max(10_000).nullable(),
    departmentId: z.string().uuid().nullable(),
  })
  .refine((r) => (r.kind === 'place') === (r.place !== null))
  .refine((r) => (r.unit === 'eur') === (r.amount !== null))
  .refine((r) => (r.kind === 'hours') === !!r.window)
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

const between = (label: string, start: string, end: string, days: Allowance['days'] = 'all'): Omit<Allowance, 'id' | 'from'> => ({ label, code: '', kind: 'hours', place: null, window: { start, end }, minMinutes: 0, days, unit: 'h', amount: null, departmentId: null });
/** What the collective agreements of some trades pay by the clock, to be entered at once. How much it is the payroll program knows. */
export const TRADES: Record<string, Array<Omit<Allowance, 'id' | 'from'>>> = {
  Handel: [between('Mo–Fr 18:30 bis 20 Uhr', '18:30', '20:00', 'workdays'), between('Mo–Fr ab 20 Uhr', '20:00', '00:00', 'workdays'), between('Samstag 13 bis 18 Uhr', '13:00', '18:00', 'saturday')],
  Bäckerei: [between('Nacht 20 bis 4 Uhr', '20:00', '04:00'), between('Früh 4 bis 6 Uhr', '04:00', '06:00')],
};

type Day = Pick<DayResult, 'date' | 'weekday' | 'holidayFactor' | 'workedMinutes' | 'oncallMinutes' | 'nightMinutes' | 'locations' | 'entries'>;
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

/**
 * Share of the night supplement in the collective agreement of hotels and restaurants (part XV): a third for every two
 * hours begun between midnight and six; a sixth when work begins at five or later, nothing from half past five on. By
 * the day a night was booked on. Breaks count as work when only their length is known, not when they were.
 */
function hospitalityNights(days: Day[], tz: string): Map<ISODate, number> {
  const nights = new Map<ISODate, { day: ISODate; minutes: number; from: string }>();
  for (const d of days) for (const e of d.entries) {
    if (e.type !== 'work' || !e.startAt || !e.endAt) continue;
    // ends in the night after its day, or after the next one: a shift from the evening before counts for that night
    for (let night = toISODate(e.startAt, tz); night <= toISODate(e.endAt, tz); night = addDays(night, 1)) {
      const [midnight, six] = [localDateTimeToInstant(night, '00:00', tz), localDateTimeToInstant(night, '06:00', tz)];
      const start = new Date(e.startAt).toISOString();
      const inside = (from: string, to: string) => Math.max(0, minutesBetween(from > midnight ? from : midnight, to < six ? to : six));
      const minutes = workedWithin({ startAt: start, endAt: new Date(e.endAt).toISOString(), breaks: (e.breaks ?? []).map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() })) }, inside);
      if (minutes <= 0) continue;
      const known = nights.get(night);
      nights.set(night, known ? { ...known, minutes: known.minutes + minutes, from: start < known.from ? start : known.from } : { day: d.date, minutes, from: start });
    }
  }
  const out = new Map<ISODate, number>();
  for (const [night, { day, minutes, from }] of nights) {
    const late = (time: string) => from >= localDateTimeToInstant(night, time, tz);
    const share = late('05:30') ? 0 : late('05:00') ? 1 / 6 : Math.min(3, Math.ceil(minutes / 120)) / 3;
    if (share) out.set(day, (out.get(day) ?? 0) + share);
  }
  return out;
}

/** Half days off that the company gives, like 24 December, are no holidays. */
function onDay(r: Allowance, weekday: number, holidayFactor: number): boolean {
  const holiday = holidayFactor >= 1;
  if (r.days === 'saturday') return weekday === 6 && !holiday;
  return r.days === 'all' || (weekday > 5 || holiday) === (r.days === 'off');
}

/** Work between two times, by days of the calendar: the hours after midnight are those of the next day. */
function windowMinutes(w: { start: string; end: string }, days: Day[], tz: string): Map<ISODate, number> {
  const out = new Map<ISODate, number>();
  for (const d of days) {
    let left = d.workedMinutes; // a break that is taken off by itself, or of which only the length is known
    for (const e of d.entries) {
      if (e.type !== 'work' || !e.startAt || !e.endAt) continue;
      const net = Math.max(0, minutesBetween(e.startAt, e.endAt) - Math.max(0, e.breakMinutes || 0));
      let mine = Math.min(net, left);
      for (let day = toISODate(e.startAt, tz); day <= toISODate(e.endAt, tz); day = addDays(day, 1)) {
        const [from, to] = [localDateTimeToInstant(day, '00:00', tz), localDateTimeToInstant(addDays(day, 1), '00:00', tz)].map((x) => Date.parse(x));
        const clip = (a: string, b: string) => {
          const [x, y] = [Math.max(Date.parse(a), from), Math.min(Date.parse(b), to)];
          return y > x ? nightOverlapMinutes(new Date(x).toISOString(), new Date(y).toISOString(), w.start, w.end, tz) : 0;
        };
        const minutes = Math.min(mine, workedWithin({ startAt: e.startAt, endAt: e.endAt, breaks: e.breaks }, clip));
        if (minutes <= 0) continue;
        mine -= minutes;
        left -= minutes;
        out.set(day, (out.get(day) ?? 0) + minutes);
      }
    }
  }
  return out;
}

/** Minutes of the day that count for this allowance; 0 when it does not count. */
function minutesOf(r: Allowance, d: Day, places: Places): number {
  if (!onDay(r, d.weekday, d.holidayFactor)) return 0;
  // a place keeps its earlier names in old bookings
  const at = r.place && currentPlace(places, r.place);
  const minutes =
    r.kind === 'oncall' ? d.oncallMinutes
    : r.kind === 'night' ? d.nightMinutes
    : r.kind === 'work' ? d.workedMinutes
    // the break that is taken off by itself is still in the hours of the places
    : Math.min(d.workedMinutes, Object.entries(d.locations).reduce((n, [l, m]) => n + (l === r.place || (at && currentPlace(places, l as never) === at) ? (m ?? 0) : 0), 0));
  return minutes >= Math.max(1, r.minMinutes) ? minutes : 0;
}

/** Days and quantity of a month. `counts`: the days on which the person was in the department. */
export function countAllowance(r: Allowance, days: Day[], places: Places, tz = 'Europe/Vienna', counts: (date: ISODate) => boolean = () => true, holidayFactor: (date: ISODate) => number = (date) => days.find((d) => d.date === date)?.holidayFactor ?? 0): { days: number; qty: number } {
  if (r.kind === 'hospitality') {
    const nights = [...hospitalityNights(days, tz)].filter(([date]) => counts(date));
    return { days: nights.length, qty: Math.round(nights.reduce((n, [, share]) => n + Math.round(share * r.amount! * 100), 0)) / 100 };
  }
  const list = r.kind === 'oncall' || r.kind === 'night' ? joinNights(days, r.kind, tz) : days;
  const counted =
    r.kind === 'hours'
      ? [...windowMinutes(r.window!, days, tz)].filter(([date, m]) => counts(date) && m >= Math.max(1, r.minMinutes) && onDay(r, isoWeekday(date), holidayFactor(date))).map(([, m]) => m)
      : list.filter((d) => counts(d.date)).map((d) => minutesOf(r, d, places)).filter((m) => m > 0);
  const n = counted.length;
  const qty = r.unit === 'eur' ? n * r.amount! : r.unit === 'h' ? counted.reduce((a, m) => a + m, 0) / 60 : n;
  return { days: n, qty: Math.round(qty * 100) / 100 };
}

/** "je Tag im Außendienst ab 3 h, nur Sa, So und Feiertag" */
export function describeAllowance(r: Allowance, department?: string | null): string {
  if (r.kind === 'hospitality') return [`je Nacht im Gastgewerbe: ein Drittel je begonnene 2 Stunden zwischen 0 und 6 Uhr, ${fmtAmount(r.amount!, 'eur')} für die ganze Nacht`, r.departmentId && `nur ${department ?? 'eine gelöschte Abteilung'}`].filter(Boolean).join(', ');
  const what = { place: `je Tag am Ort „${r.place ? placeLabel(r.place) : ''}“`, oncall: 'je Tag Rufbereitschaft', night: 'je Tag mit Nachtarbeit', work: 'je Arbeitstag', hours: `je Tag mit Arbeit zwischen ${r.window?.start} und ${r.window?.end} Uhr` }[r.kind];
  return [
    what + (r.minMinutes > 1 ? ` ab ${formatHoursInput(r.minMinutes)} h` : ''),
    r.days === 'workdays' && 'nur Mo–Fr ohne Feiertage',
    r.days === 'saturday' && 'nur Samstag ohne Feiertage',
    r.days === 'off' && 'nur Sa, So und Feiertage',
    r.departmentId && `nur ${department ?? 'eine gelöschte Abteilung'}`,
    r.unit === 'eur' ? `${fmtAmount(r.amount!, 'eur')} je Tag` : r.unit === 'h' ? 'gemeldet werden die Stunden' : `gemeldet wird die Zahl der Tage (${PAY_UNITS[r.unit]})`,
  ].filter(Boolean).join(', ');
}
