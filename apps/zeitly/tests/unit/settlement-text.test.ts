import { expect, it } from 'vitest';
import { DEFAULT_EMPLOYMENT, type Employment, type PeriodSummary } from '@/domain/types';
import { beyondUsual, paidMinutes } from '@/lib/settlement-text';

const emp: Employment = { ...DEFAULT_EMPLOYMENT, startDate: '2020-01-01' };
const month = (x: Partial<PeriodSummary>) => ({ from: '2026-11-01', to: '2026-11-30', overtimeMinutes: 0, overtime50Minutes: x.overtimeMinutes ?? 0, overtime100Minutes: 0, mehrarbeitMinutes: 0, ...x }) as PeriodSummary;
const settled = { paid50: 120, paid100: 60, paidExtra: 30, kept50: 0, kept100: 0, keptExtra: 0, bonus: 0, bonusPaid: false, covered: 0 } as unknown as NonNullable<PeriodSummary['settlement']>;

it('a month that nobody has looked into says what its approval brings', () => {
  expect(beyondUsual(month({}), emp)).toBeNull();
  expect(paidMinutes(month({}), emp)).toBe(0);
  const paid = month({ overtimeMinutes: 180, mehrarbeitMinutes: 30, settlement: settled, holidayPaidMinutes: 240 });
  expect(beyondUsual(paid, emp)).toBe('Überstunden: 3:30 h ausbezahlt · Arbeit am Feiertag: 4:00 h ausbezahlt');
  expect(paidMinutes(paid, emp)).toBe(450);
});
it('without a rule the hours go to payroll and stay in the account; all-in covers its own', () => {
  const kept = month({ overtimeMinutes: 180 });
  expect(beyondUsual(kept, emp)).toBe('Überstunden: 3:00 h, werden der Lohnverrechnung gemeldet und bleiben am Zeitkonto');
  expect(paidMinutes(kept, emp)).toBe(0);
  expect(beyondUsual(kept, { ...emp, allIn: true })).toBe('Überstunden: 3:00 h mit All-in abgegolten');
});
it('credit that was paid out by hand counts as well', () => {
  const s = month({ bookings: [{ kind: 'payout', minutes: -300 }] as unknown as PeriodSummary['bookings'] });
  expect(beyondUsual(s, emp)).toBe('Guthaben: 5:00 h ausbezahlt');
  expect(paidMinutes(s, emp)).toBe(300);
});
