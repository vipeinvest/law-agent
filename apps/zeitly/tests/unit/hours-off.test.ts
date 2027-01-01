import { describe, expect, it } from 'vitest';
import { absenceMinutes, countAbsenceDays } from '@/domain/workday';
import { missingDays } from '@/domain/open-points';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type Employment, type TimeEntry } from '@/domain/types';
import { absenceLabel } from '@/lib/format';

const employment: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], startDate: '2020-01-01' };
const off = (type: Absence['type'], minutes: number | null, more: Partial<Absence> = {}): Absence => ({ id: type + minutes, userId: 'u', dateFrom: '2026-11-10', dateTo: '2026-11-10', type, portion: 0.5, minutes, note: null, status: 'approved', ...more });
const work = (start: string, end: string): TimeEntry => ({ id: start, userId: 'u', date: '2026-11-10', startAt: `2026-11-10T${start}:00+01:00`, endAt: `2026-11-10T${end}:00+01:00`, breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' });
const month = (absences: Absence[], entries: TimeEntry[] = []) => evaluatePeriod({ userId: 'u', year: 2026, month: 11, entries, absences, employment, rules: DEFAULT_RULES, balanceStartMinutes: 0, now: '2026-12-01T06:00:00.000Z' });
const day = (absences: Absence[], entries: TimeEntry[] = []) => month(absences, entries).days.find((d) => d.date === '2026-11-10')!;

describe('some hours off', () => {
  it('a doctor is paid for exactly the hours it took', () => {
    const d = day([off('special_leave', 95)], [work('08:00', '14:07')]);
    expect([d.targetMinutes, d.creditMinutes, d.workedMinutes]).toEqual([462, 95, 367]);
    expect(missingDays([d], '2026-12-01')).toEqual([]);
    expect(absenceLabel(d)).toBe('Sonderurlaub (1:35 h)');
  });
  it('time off in lieu takes just as much from the account, and unpaid hours lower the target', () => {
    expect(day([off('time_comp', 120)])).toMatchObject({ timeCompMinutes: 120, creditMinutes: 0 });
    expect(day([off('unpaid', 120)])).toMatchObject({ targetMinutes: 342, creditMinutes: 0 });
  });
  it('never gives more than the day has, also together with half a day', () => {
    expect(day([off('other', 700)]).creditMinutes).toBe(462);
    const d = day([off('vacation', null), off('other', 300)]);
    expect(d.creditMinutes).toBe(462);
    expect(absenceLabel(d)).toBe('Urlaub (½) + Sonstiges (3:51 h)');
  });
  it('counts as part of a day, with two decimals, and not at all on a day without work', () => {
    expect(month([off('special_leave', 95)]).absenceDays.special_leave).toBe(0.21);
    const input = { rules: DEFAULT_RULES, employment, from: '2026-11-01', to: '2026-11-30' };
    expect(countAbsenceDays({ ...input, absences: [off('care_leave', 95)] }).care_leave).toBeCloseTo(0.2056, 3);
    expect(absenceMinutes({ ...input, absences: [off('time_comp', 95)] }).time_comp).toBe(95);
    const sunday = month([off('other', 95, { dateFrom: '2026-11-08', dateTo: '2026-11-08' })]);
    expect([sunday.absenceDays.other, sunday.days[7].creditMinutes]).toEqual([0, 0]);
  });
});
