import { expect, it } from 'vitest';
import { missingDays, partlyCovered } from '@/domain/open-points';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence } from '@/domain/types';

it('tells open days with half their time covered from whole ones', () => {
  const half: Absence = { id: 'a', userId: 'u', dateFrom: '2026-12-03', dateTo: '2026-12-03', type: 'vacation', portion: 0.5, note: null, status: 'approved' };
  const lieu: Absence = { ...half, id: 'b', dateFrom: '2026-12-04', dateTo: '2026-12-04', type: 'time_comp' };
  const { days } = evaluatePeriod({ userId: 'u', year: 2026, month: 12, rules: DEFAULT_RULES, employment: DEFAULT_EMPLOYMENT, entries: [], absences: [half, lieu], balanceStartMinutes: 0, now: '2027-02-01T06:00:00Z' });
  const missing = missingDays(days, '2027-01-01');
  expect(missing).toContain('2026-12-02');
  // the afternoon of 24 and 31 December is off here
  expect(partlyCovered(days, missing)).toEqual(['2026-12-03', '2026-12-04', '2026-12-24', '2026-12-31']);
});
