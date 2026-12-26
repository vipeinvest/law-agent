import { describe, expect, it } from 'vitest';
import { allowanceSchema, allowancesOf, countAllowance, describeAllowance, type Allowance } from '@/domain/allowances';
import { DEFAULT_PLACES, type Places } from '@/domain/places';

const rule = (more: Partial<Allowance> = {}): Allowance => ({ id: '11111111-1111-4111-8111-111111111111', label: 'Außendienst', code: '', kind: 'place', place: 'field', minMinutes: 0, days: 'all', unit: 'st', amount: null, departmentId: null, ...more });
type Day = Parameters<typeof countAllowance>[1][number];
const day = (weekday: number, more: Partial<Day> = {}): Day => ({ weekday, isHoliday: false, workedMinutes: 0, oncallMinutes: 0, nightMinutes: 0, locations: {}, ...more });
const count = (r: Partial<Allowance>, days: Day[], places: Places = DEFAULT_PLACES) => countAllowance(rule(r), days, places);

describe('allowances that follow from the records', () => {
  it('days at a place, also under its earlier name, from so many hours on', () => {
    const days = [day(1, { locations: { field: 120, office: 360 } }), day(2, { locations: { field: 480 } }), day(3, { locations: { office: 480 } })];
    expect(count({}, days)).toEqual({ days: 2, qty: 2 });
    expect(count({ minMinutes: 180 }, days)).toEqual({ days: 1, qty: 1 });
    const places: Places = { list: ['site:Filiale Graz', 'office'], standard: 'office', former: [['site:Graz', 'site:Filiale Graz']] };
    const moved = [day(1, { locations: { 'site:Graz': 60 } }), day(2, { locations: { 'site:Filiale Graz': 60 } }), day(3, { locations: { 'site:Linz': 60 } })];
    expect(count({ place: 'site:Filiale Graz' }, moved, places).days).toBe(2);
    // chosen before the place was renamed
    expect(count({ place: 'site:Graz' }, moved, places).days).toBe(2);
    expect(count({ place: 'site:Linz' }, moved, places).days).toBe(1);
  });
  it('days, hours or an amount for each day', () => {
    const days = [day(1, { nightMinutes: 100 }), day(2, { nightMinutes: 150 }), day(3)];
    const night = { kind: 'night', place: null } as const;
    expect(count({ ...night, unit: 'h' }, days)).toEqual({ days: 2, qty: 4.17 });
    expect(count({ ...night, unit: 'eur', amount: 12.35 }, days)).toEqual({ days: 2, qty: 24.7 });
    expect(count({ ...night, unit: 'd' }, [])).toEqual({ days: 0, qty: 0 });
  });
  it('a holiday counts with the weekend', () => {
    const days = [1, 2, 6, 7].map((w) => day(w, { oncallMinutes: 900, isHoliday: w === 2 }));
    expect((['all', 'workdays', 'off'] as const).map((d) => count({ kind: 'oncall', place: null, days: d }, days).days)).toEqual([4, 1, 3]);
    expect(count({ kind: 'work', place: null }, days).days).toBe(0);
  });
  it('a place, an amount: only where they belong, and broken settings are none', () => {
    const ok = (r: Partial<Allowance>) => allowanceSchema.safeParse(rule(r)).success;
    expect([ok({}), ok({ place: null }), ok({ kind: 'work' }), ok({ unit: 'eur' }), ok({ amount: 5 }), ok({ unit: 'eur', amount: 5 })]).toEqual([true, false, false, false, false, true]);
    expect(allowancesOf({ allowances: [{ label: 'x' }] })).toEqual([]);
    expect(allowancesOf({ allowances: [rule()] })).toEqual([rule()]);
  });
  it('is said in one line', () => {
    expect(describeAllowance(rule({ minMinutes: 180, days: 'off', unit: 'eur', amount: 12.5 }), 'Montage')).toBe('je Tag am Ort „Außendienst“ ab 3 h, nur Sa, So und Feiertage, nur Montage, 12,50 € je Tag');
    expect(describeAllowance(rule({ kind: 'oncall', place: null }))).toBe('je Tag Rufbereitschaft, gemeldet wird die Zahl der Tage (Stück)');
  });
});
