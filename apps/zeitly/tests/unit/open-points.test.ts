import { expect, it } from 'vitest';
import { missingDays, partlyCovered, unplannedDays } from '@/domain/open-points';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type DayResult } from '@/domain/types';

it('tells open days with half their time covered from whole ones', () => {
  const half: Absence = { id: 'a', userId: 'u', dateFrom: '2026-12-03', dateTo: '2026-12-03', type: 'vacation', portion: 0.5, note: null, status: 'approved' };
  const lieu: Absence = { ...half, id: 'b', dateFrom: '2026-12-04', dateTo: '2026-12-04', type: 'time_comp' };
  const { days } = evaluatePeriod({ userId: 'u', year: 2026, month: 12, rules: DEFAULT_RULES, employment: DEFAULT_EMPLOYMENT, entries: [], absences: [half, lieu], balanceStartMinutes: 0, now: '2027-02-01T06:00:00Z' });
  const missing = missingDays(days, '2027-01-01');
  expect(missing).toContain('2026-12-02');
  // the afternoon of 24 and 31 December is off here
  expect(partlyCovered(days, missing)).toEqual(['2026-12-03', '2026-12-04', '2026-12-24', '2026-12-31']);
});

it('knows the weeks nobody made a roster for', () => {
  // October 2026 begins on a Thursday
  const day = (n: number, more: Partial<DayResult> = {}) => ({ date: `2026-10-${String(n).padStart(2, '0')}`, targetMinutes: 0, absenceType: null, beforeAccount: false, ...more }) as DayResult;
  const dates = (days: DayResult[], byRoster = (_: string) => true, weeks: Array<{ isoWeek: string; roster?: true }> = [{ isoWeek: '2026-W40' }]) => unplannedDays(days, byRoster, weeks).map((d) => Number(d.date.slice(8)));
  expect(dates([day(1), day(2), day(5), day(6, { targetMinutes: 480 }), day(12)])).toEqual([1, 2, 12]);
  // sick leave brings hours, but no roster, unless there were shifts in the same week
  expect(dates([day(5, { targetMinutes: 480, absenceType: 'sick' }), day(9), day(10)], undefined, [{ isoWeek: '2026-W41', roster: true }])).toEqual([]);
  expect(dates([day(5, { targetMinutes: 480, absenceType: 'sick' }), day(6)])).toEqual([5, 6]);
  // neither does a contract with fixed days, which ended on Monday
  expect(dates([day(5, { targetMinutes: 480 }), day(6)], (d) => d > '2026-10-05')).toEqual([6]);
  // the shifts of the first week are in September
  expect(dates([day(1), day(2), day(5)], undefined, [{ isoWeek: '2026-W40', roster: true }])).toEqual([5]);
});
