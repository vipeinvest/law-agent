import { expect, it } from 'vitest';
import { fmtAmount, parseAmount } from '@/domain/pay-items';

it('reads amounts as people type them, a deduction with a minus', () => {
  expect(['150', '12,5', '1.250,50', '-30', '− 30', '12.500'].map(parseAmount)).toEqual([150, 12.5, 1250.5, -30, -30, 12500]);
  expect(['', '0', '-', 'viel', '1,250', '30-'].map(parseAmount)).toEqual([null, null, null, null, null, null]);
});
it('writes them with their unit', () => {
  expect([fmtAmount(1250.5, 'eur'), fmtAmount(-3, 'st'), fmtAmount(120, 'km'), fmtAmount(2.5, 'd')]).toEqual(['1.250,50 €', '-3 Stück', '120 km', '2,5 Tage']);
});
