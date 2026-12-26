import { z } from 'zod';
import { de, tk, type T } from '@/i18n/core';
import { isoDate } from './fields';
import type { ISODate } from './types';

export const VEHICLES = { car: tk('Auto'), motorcycle: tk('Motorrad oder Moped'), bike: tk('Fahrrad') } as const;
export type Vehicle = keyof typeof VEHICLES;
const vehicle = z.enum(Object.keys(VEHICLES) as [Vehicle, ...Vehicle[]]);

const rate = z.number().min(0).max(5).transform((n) => Math.round(n * 100) / 100);
export const tripRulesSchema = z.object({
  /** People can enter trips. */
  on: z.boolean(),
  /** Wage type for payroll. */
  code: z.string().trim().max(20),
  /** EUR for a kilometre, and for each person who goes along in the car. A vehicle with 0 cannot be chosen. */
  car: rate,
  motorcycle: rate,
  bike: rate,
  passenger: rate,
});
export type TripRules = z.infer<typeof tripRulesSchema>;
/** The official mileage allowance since 1 July 2025; more than that is taxed as pay. */
export const OFFICIAL: TripRules = { on: false, code: '', car: 0.5, motorcycle: 0.25, bike: 0.25, passenger: 0.15 };
/** Kilometres a year for which it is free of tax. */
export const YEAR_LIMIT: Record<'motor' | 'bike', number> = { motor: 30_000, bike: 3_000 };

export function tripRules(settings: Record<string, unknown> | null | undefined): TripRules {
  const p = tripRulesSchema.safeParse(settings?.trips);
  return p.success ? p.data : OFFICIAL;
}

const place = z.string().trim().min(1).max(120);
export const tripSchema = z.object({
  date: isoDate,
  origin: place,
  destination: place,
  roundTrip: z.boolean(),
  purpose: z.string().trim().min(1).max(200),
  vehicle,
  km: z.number().min(0.1).max(3000),
  passengers: z.number().int().min(0).max(8).default(0),
  odometer: z.number().int().min(0).max(9_999_999).nullable().default(null),
});
export type TripInput = z.infer<typeof tripSchema>;

export interface Trip extends TripInput {
  id: string;
  /** Why it is not paid. */
  refused: string | null;
  paid: boolean;
  /** Another one as soon as anything about the trip changes. */
  version: string;
  /** What was paid. */
  amount: number | null;
}

const cents = (n: number) => Math.round(n * 100) / 100;
/** EUR for one trip. In tenths of a kilometre and whole cents, so that half a cent is rounded up as on paper. */
export const tripAmount = (t: Pick<TripInput, 'vehicle' | 'km' | 'passengers'>, r: TripRules): number => Math.round((Math.round(t.km * 10) * Math.round((r[t.vehicle] + (t.vehicle === 'car' ? t.passengers * r.passenger : 0)) * 100)) / 10) / 100;
export const sumOf = (trips: Array<Pick<TripInput, 'vehicle' | 'km' | 'passengers'> & { amount?: number | null }>, r: TripRules): number => cents(trips.reduce((n, t) => n + (t.amount ?? tripAmount(t, r)), 0));
/** "Wien – Linz und zurück" */
export const routeOf = (x: Pick<TripInput, 'origin' | 'destination' | 'roundTrip'>, t: T = de): string => t(x.roundTrip ? '{from} – {to} und zurück' : '{from} – {to}', { from: x.origin, to: x.destination });
export const kmOf = (trips: Array<Pick<TripInput, 'km'>>): number => Math.round(trips.reduce((n, t) => n + t.km, 0) * 10) / 10;

/** "12", "12,5", "1.250"; null when it is no distance. */
export function parseKm(text: string): number | null {
  const s = text.trim().replace(/\s*km$/i, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const n = /^\d+(\.\d+)?$/.test(s) ? Math.round(Number(s) * 10) / 10 : NaN;
  return n > 0 && n <= 3000 ? n : null;
}

/** The routes somebody drives again and again, the latest first. */
export function usualRoutes(trips: Trip[], max = 4): Trip[] {
  const out = new Map<string, Trip>();
  for (const t of [...trips].sort((a, b) => b.date.localeCompare(a.date))) {
    const key = JSON.stringify([t.origin.toLowerCase(), t.destination.toLowerCase(), t.roundTrip, t.vehicle]);
    if (!out.has(key)) out.set(key, t);
  }
  return [...out.values()].slice(0, max);
}

/** Trips that stand there twice: the same day, route and kilometres. */
export function twice(trips: Trip[]): Set<string> {
  const seen = new Map<string, string>();
  const out = new Set<string>();
  for (const t of trips) {
    const key = JSON.stringify([t.date, t.origin.toLowerCase(), t.destination.toLowerCase(), t.roundTrip, t.vehicle, t.km]);
    if (seen.has(key)) out.add(seen.get(key)!).add(t.id);
    else seen.set(key, t.id);
  }
  return out;
}

/** Kinds of vehicles with which more was driven this year than is free of tax. */
export function beyondYear(trips: Array<Pick<Trip, 'vehicle' | 'km' | 'refused'>>): Array<'motor' | 'bike'> {
  const km = { motor: 0, bike: 0 };
  for (const t of trips) if (!t.refused) km[t.vehicle === 'bike' ? 'bike' : 'motor'] += t.km;
  return (['motor', 'bike'] as const).filter((k) => km[k] > YEAR_LIMIT[k]);
}

/** Trips can be entered for the last year, not ahead. */
export const firstTripDay = (today: ISODate): ISODate => `${Number(today.slice(0, 4)) - 1}${today.slice(4) === '-02-29' ? '-02-28' : today.slice(4)}`;
