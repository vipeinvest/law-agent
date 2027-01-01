import { expect, it } from 'vitest';
import { layDay } from '@/domain/crew-parts';

const laid = (...parts: string[]) => layDay(parts.map((p) => ({ start: p.slice(0, 5), end: p.slice(6) }))).map(({ from, to }) => [from / 60, to / 60]);

it('a day stays a day, in whatever order its parts are entered', () => {
  expect(laid('07:00-12:00', '13:00-16:00')).toEqual([[7, 12], [13, 16]]);
  expect(laid('13:00-16:00', '07:00-12:00')).toEqual([[13, 16], [7, 12]]);
  // early and late on the same day, with a long time between them
  expect(laid('07:00-08:00', '20:00-23:00')).toEqual([[7, 8], [20, 23]]);
  expect(laid('01:00-05:00')).toEqual([[1, 5]]);
});
it('goes on after midnight', () => {
  expect(laid('15:00-01:00')).toEqual([[15, 25]]);
  expect(laid('14:00-15:00', '15:00-01:00', '01:00-02:00')).toEqual([[14, 15], [15, 25], [25, 26]]);
  expect(laid('01:00-02:00', '15:00-01:00', '14:00-15:00')).toEqual([[25, 26], [15, 25], [14, 15]]);
  expect(laid('16:00-00:00', '00:00-01:00')).toEqual([[16, 24], [24, 25]]);
  expect(laid('20:00-06:00', '06:30-07:30')).toEqual([[20, 30], [30.5, 31.5]]);
  // nothing crosses midnight, but the way home begins after it
  expect(laid('16:00-23:30', '00:30-01:30')).toEqual([[16, 23.5], [24.5, 25.5]]);
});
it('no time at all is no day', () => {
  expect(laid('08:00-08:00')).toEqual([[8, 8]]);
});
