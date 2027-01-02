import { describe, expect, it } from 'vitest';
import { beyondYear, firstTripDay, kmOf, OFFICIAL, parseKm, routeOf, sumOf, tripAmount, tripRules, twice, usualRoutes, type Trip } from '@/domain/trips';

const trip = (p: Partial<Trip> = {}): Trip => ({ id: 'a', date: '2026-10-05', origin: 'Wien', destination: 'Linz', roundTrip: true, purpose: 'Kunde', vehicle: 'car', km: 100, passengers: 0, odometer: null, refused: null, paid: false, amount: null, version: 'v', ...p });

describe('mileage allowance', () => {
  it('is paid by vehicle, and in a car for those who go along', () => {
    expect(tripAmount(trip(), OFFICIAL)).toBe(50);
    expect(tripAmount(trip({ passengers: 2 }), OFFICIAL)).toBe(80);
    expect(tripAmount(trip({ vehicle: 'motorcycle', passengers: 2 }), OFFICIAL)).toBe(25);
    expect(tripAmount(trip({ vehicle: 'bike', km: 7.5 }), OFFICIAL)).toBe(1.88);
  });
  it('rounds half a cent up for every distance and number of people', () => {
    expect([8.7, 12.7, 32.3].map((km) => tripAmount(trip({ km, passengers: 1 }), OFFICIAL))).toEqual([5.66, 8.26, 21]);
    for (let tenths = 1; tenths <= 30_000; tenths++)
      for (const passengers of [0, 1, 2, 3]) {
        const exact = tenths * (50 + 15 * passengers); // tenths of a cent
        if (tripAmount(trip({ km: tenths / 10, passengers }), OFFICIAL) !== Math.floor((exact + 5) / 10) / 100) throw new Error(`${tenths / 10} km, ${passengers}`);
      }
  });
  it('adds up what each trip says, and keeps what was paid', () => {
    const list = [trip({ km: 0.1 }), trip({ km: 7.3 }), trip({ km: 10, amount: 4.2, paid: true })];
    expect(kmOf(list)).toBe(17.4);
    expect(sumOf(list, OFFICIAL)).toBe(7.9);
  });
  it('goes by the official rates until the company says otherwise', () => {
    expect(tripRules(null)).toEqual(OFFICIAL);
    expect(tripRules({ trips: { ...OFFICIAL, on: true, car: 0.42 } })).toMatchObject({ on: true, car: 0.42 });
    expect(tripRules({ trips: { on: 'yes' } })).toEqual(OFFICIAL);
  });
  it('tells when a year holds more than is free of tax, for bicycles on their own', () => {
    expect(beyondYear([trip({ km: 2999 }), trip({ vehicle: 'bike', km: 3000 })])).toEqual([]);
    expect(beyondYear([...Array(11)].map(() => trip({ km: 2800 })))).toEqual(['motor']);
    expect(beyondYear([trip({ vehicle: 'bike', km: 3000 }), trip({ vehicle: 'bike', km: 1 })])).toEqual(['bike']);
    expect(beyondYear([trip({ vehicle: 'bike', km: 3000 }), trip({ vehicle: 'bike', km: 1, refused: 'doppelt' })])).toEqual([]);
  });
});

describe('entering a trip', () => {
  it('reads kilometres as people write them', () => {
    expect(['24', '7,5', '7.5', ' 120 km', '1.250', '12,34'].map(parseKm)).toEqual([24, 7.5, 7.5, 120, 1250, 12.3]);
    expect(['', '0', '-5', 'viel', '3001', '0,04'].map(parseKm)).toEqual([null, null, null, null, null, null]);
  });
  it('offers each usual route once, as it was driven last', () => {
    const list = [trip({ id: '1', date: '2026-10-01', km: 90 }), trip({ id: '2', date: '2026-10-03', origin: 'wien' }), trip({ id: '3', date: '2026-10-02', roundTrip: false })];
    expect(usualRoutes(list).map((t) => t.id)).toEqual(['2', '3']);
  });
  it('notices the same trip twice on one day', () => {
    expect([...twice([trip({ id: '1' }), trip({ id: '2', origin: 'WIEN' }), trip({ id: '3', date: '2026-10-06' }), trip({ id: '4', km: 99 })])]).toEqual(['1', '2']);
  });
  it('names the way back', () => {
    expect(routeOf(trip())).toBe('Wien – Linz und zurück');
    expect(routeOf(trip({ roundTrip: false }))).toBe('Wien – Linz');
  });
  it('reaches back a year, also from a leap day', () => {
    expect(firstTripDay('2026-10-05')).toBe('2025-10-05');
    expect(firstTripDay('2028-02-29')).toBe('2027-02-28');
  });
});
