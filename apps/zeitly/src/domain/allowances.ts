import { z } from 'zod';
import { currentPlace, placeLabel, placeSchema, type Places } from './places';
import { fmtAmount, PAY_UNITS } from './pay-items';
import { formatHoursInput } from './hours';
import type { DayResult } from './types';

/** An allowance that follows from the records: so much for each day of a kind. */
export const allowanceSchema = z
  .object({
    id: z.string().uuid(),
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

export function allowancesOf(settings: Record<string, unknown> | null | undefined): Allowance[] {
  const p = z.array(allowanceSchema).max(MAX_ALLOWANCES).safeParse(settings?.allowances);
  return p.success ? p.data : [];
}

type Day = Pick<DayResult, 'weekday' | 'isHoliday' | 'workedMinutes' | 'oncallMinutes' | 'nightMinutes' | 'locations'>;

/** Minutes of the day that count for this allowance; 0 when it does not count. */
function minutesOf(r: Allowance, d: Day, places: Places): number {
  const off = d.weekday > 5 || d.isHoliday;
  if (r.days !== 'all' && off !== (r.days === 'off')) return 0;
  // a place keeps its earlier names in old bookings
  const at = r.place && currentPlace(places, r.place);
  const minutes =
    r.kind === 'oncall' ? d.oncallMinutes
    : r.kind === 'night' ? d.nightMinutes
    : r.kind === 'work' ? d.workedMinutes
    : Object.entries(d.locations).reduce((n, [l, m]) => n + (l === r.place || (at && currentPlace(places, l as never) === at) ? (m ?? 0) : 0), 0);
  return minutes >= Math.max(1, r.minMinutes) ? minutes : 0;
}

/** Days and quantity of a month. */
export function countAllowance(r: Allowance, days: Day[], places: Places): { days: number; qty: number } {
  const counted = days.map((d) => minutesOf(r, d, places)).filter((m) => m > 0);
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
    department && `nur ${department}`,
    r.unit === 'eur' ? `${fmtAmount(r.amount!, 'eur')} je Tag` : r.unit === 'h' ? 'gemeldet werden die Stunden' : `gemeldet wird die Zahl der Tage (${PAY_UNITS[r.unit]})`,
  ].filter(Boolean).join(', ');
}
