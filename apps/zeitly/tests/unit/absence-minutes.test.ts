import { expect, it } from 'vitest';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence } from '@/domain/types';
import { absenceMinutes } from '@/domain/workday';

it('two half days of a kind are one day, also when half of it is not a whole minute', () => {
  const employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 1875, workDays: [1, 2, 3, 4, 5] }; // 6:15 h a day
  const half = (id: string): Absence => ({ id, userId: 'u', dateFrom: '2027-03-01', dateTo: '2027-03-01', type: 'time_comp', portion: 0.5, note: null, status: 'approved' });
  const of = (absences: Absence[]) => absenceMinutes({ rules: DEFAULT_RULES, employment, absences, from: '2027-03-01', to: '2027-03-31' }).time_comp;
  expect(of([half('a'), half('b')])).toBe(375);
  expect(of([half('a')])).toBe(188);
});
