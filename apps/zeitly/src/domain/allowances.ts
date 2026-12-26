import { z } from 'zod';
import { currentPlace, placeLabel, placeSchema, type Places } from './places';
import { fmtAmount, PAY_UNITS } from './pay-items';
import { formatHoursInput } from './hours';
import { addDays, minutesBetween, toISODate } from './time';
import type { DayResult, ISODate, TimeEntry } from './types';

/** An allowance that follows from the records: so much for each day of a kind. One that was changed is there twice, each with its first month. */
export const allowanceSchema = z
  .object({
    id: z.string().uuid(),
    /** The first month it applies to like this. */
    from: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/),
    label: z.string().trim().min(1).max(80),
    code: z.string().trim().max(20),
    kind: z.enum(['place', 'oncall', 'night', 'work']),
    /** Only for `place`. */
    place: placeSchema.nullable(),
    /** The day needs at least so many minutes of this kind. */
    minMinutes: z.number().int().min(0).max(1440),
    /** Which days count: all, Monday to Friday without holidays, or the others. */
    days: z.enum(['all', 'workdays', 'off']),
    /** What payroll is told: the number of days, their hours, or an amount for each day. */
    unit: z.enum(['st', 'd', 'h', 'eur']),
    amount: z.number().min(0.01).max(10_000).nullable(),
    departmentId: z.string().uuid().nullable(),
  })
  .refine((r) => (r.kind === 'place') === (r.place !== null))
  .refine((r) => (r.unit === 'eur') === (r.amount !== null));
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

/** Minutes of the day that count for this allowance; 0 when it does not count. */
function minutesOf(r: Allowance, d: Day, places: Places): number {
  // half days off that the company gives, like 24 December, are no holidays
  const off = d.weekday > 5 || d.holidayFactor >= 1;
  if (r.days !== 'all' && off !== (r.days === 'off')) return 0;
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
export function countAllowance(r: Allowance, days: Day[], places: Places, tz = 'Europe/Vienna', counts: (date: ISODate) => boolean = () => true): { days: number; qty: number } {
  const list = r.kind === 'oncall' || r.kind === 'night' ? joinNights(days, r.kind, tz) : days;
  const counted = list.filter((d) => counts(d.date)).map((d) => minutesOf(r, d, places)).filter((m) => m > 0);
  const n = counted.length;
  const qty = r.unit === 'eur' ? n * r.amount! : r.unit === 'h' ? counted.reduce((a, m) => a + m, 0) / 60 : n;
  return { days: n, qty: Math.round(qty * 100) / 100 };
}

/** "je Tag im Außendienst ab 3 h, nur Sa, So und Feiertag" */
export function describeAllowance(r: Allowance, department?: string | null): string {
  const what = { place: `je Tag am Ort „${r.place ? placeLabel(r.place) : ''}“`, oncall: 'je Tag Rufbereitschaft', night: 'je Tag mit Nachtarbeit', work: 'je Arbeitstag' }[r.kind];
  return [
    what + (r.minMinutes > 1 ? ` ab ${formatHoursInput(r.minMinutes)} h` : ''),
    r.days === 'workdays' && 'nur Mo–Fr ohne Feiertage',
    r.days === 'off' && 'nur Sa, So und Feiertage',
    r.departmentId && `nur ${department ?? 'eine gelöschte Abteilung'}`,
    r.unit === 'eur' ? `${fmtAmount(r.amount!, 'eur')} je Tag` : r.unit === 'h' ? 'gemeldet werden die Stunden' : `gemeldet wird die Zahl der Tage (${PAY_UNITS[r.unit]})`,
  ].filter(Boolean).join(', ');
}
