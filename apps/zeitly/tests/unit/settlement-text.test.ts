import { expect, it } from 'vitest';
import type { PeriodSummary } from '@/domain/types';
import { beyondUsual, paidMinutes } from '@/lib/settlement-text';

const month = (x: Partial<PeriodSummary>) => ({ overtimeMinutes: 0, mehrarbeitMinutes: 0, ...x }) as PeriodSummary;
const settled = { paid50: 120, paid100: 60, paidExtra: 30, kept50: 0, kept100: 0, keptExtra: 0, bonus: 0, bonusPaid: 0, covered: 0 } as unknown as NonNullable<PeriodSummary['settlement']>;

it('a month that nobody has looked into says what its approval brings', () => {
  expect(beyondUsual(month({}))).toBeNull();
  expect(paidMinutes(month({}))).toBe(0);
  const paid = month({ overtimeMinutes: 180, mehrarbeitMinutes: 30, settlement: settled, holidayPaidMinutes: 240 });
  expect(beyondUsual(paid)).toBe('Überstunden: 3:30 h ausbezahlt · Arbeit am Feiertag: 4:00 h ausbezahlt');
  expect(paidMinutes(paid)).toBe(450);
  // without a rule nothing is paid by itself
  const kept = month({ overtimeMinutes: 180 });
  expect(beyondUsual(kept)).toBe('Überstunden: 3:00 h, bleiben am Zeitkonto');
  expect(paidMinutes(kept)).toBe(0);
});
