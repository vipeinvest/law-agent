import { expect, it } from 'vitest';
import { daysWorked, layDay } from '@/domain/crew-parts';

const laid = (...parts: string[]) => layDay(parts.map((p) => ({ start: p.slice(0, 5), end: p.slice(6) }))).map(({ from, to }) => [from / 60, to / 60]);

it('a day stays a day, in whatever order its parts are entered', () => {
  expect(laid('07:00-12:00', '13:00-16:00')).toEqual([[7, 12], [13, 16]]);
  expect(laid('13:00-16:00', '07:00-12:00')).toEqual([[13, 16], [7, 12]]);
  // early and late on the same day, with a long time between them
  expect(laid('07:00-08:00', '20:00-23:00')).toEqual([[7, 8], [20, 23]]);
  expect(laid('01:00-05:00')).toEqual([[1, 5]]);
  // setting up in the morning, the party in the evening
  expect(laid('08:00-12:00', '18:00-03:00')).toEqual([[8, 12], [18, 27]]);
  expect(laid('04:30-08:30', '17:00-21:00')).toEqual([[4.5, 8.5], [17, 21]]);
  expect(laid('02:00-08:00', '15:00-18:00')).toEqual([[2, 8], [15, 18]]);
});
it('goes on after midnight', () => {
  expect(laid('15:00-01:00')).toEqual([[15, 25]]);
  expect(laid('14:00-15:00', '15:00-01:00', '01:00-02:00')).toEqual([[14, 15], [15, 25], [25, 26]]);
  expect(laid('01:00-02:00', '15:00-01:00', '14:00-15:00')).toEqual([[25, 26], [15, 25], [14, 15]]);
  expect(laid('16:00-00:00', '00:00-01:00')).toEqual([[16, 24], [24, 25]]);
  expect(laid('20:00-06:00', '06:30-07:30')).toEqual([[20, 30], [30.5, 31.5]]);
  // nothing crosses midnight, but the way home begins after it
  expect(laid('16:00-23:30', '00:30-01:30')).toEqual([[16, 23.5], [24.5, 25.5]]);
  // all three: the morning stays, the way home goes along
  expect(laid('00:00-01:00', '08:00-12:00', '16:00-00:00')).toEqual([[24, 25], [8, 12], [16, 24]]);
});
it('no time at all is no day', () => {
  expect(laid('08:00-08:00')).toEqual([[8, 8]]);
});
it('tidying up long after the last guest and the way home after a night belong to the evening', () => {
  expect(laid('12:00-20:30', '00:10-02:00')).toEqual([[12, 20.5], [24 + 1 / 6, 26]]);
  expect(laid('18:00-05:00', '06:30-07:30')).toEqual([[18, 29], [30.5, 31.5]]);
  // where it can be either, the order says which: the morning that is written down first was first
  expect(laid('04:00-07:00', '18:00-00:00')).toEqual([[4, 7], [18, 24]]);
  expect(laid('18:00-00:00', '04:00-07:00')).toEqual([[18, 24], [28, 31]]);
  expect(laid('06:30-10:00', '22:00-05:00')).toEqual([[6.5, 10], [22, 29]]);
  // breakfast and a late evening on the same day
  expect(laid('05:00-08:00', '18:00-02:00')).toEqual([[5, 8], [18, 26]]);
});
it('an evening that goes on after midnight is one day, except for the first of a month', () => {
  const at = (date: string, start: string, end: string | null) => ({ date, start_at: `${date}T${start}:00Z`, end_at: end && `${date}T${end}:00Z` });
  const days = (...list: Array<ReturnType<typeof at>>) => daysWorked(list, '2027-02-01', 'UTC');
  expect(days(at('2027-02-05', '16:00', '23:30'), at('2027-02-06', '00:30', '02:00'))).toBe(1);
  expect(days(at('2027-02-05', '16:00', '23:30'), at('2027-02-06', '00:30', null))).toBe(1);
  expect(days(at('2027-02-05', '16:00', '23:30'), at('2027-02-06', '09:00', '12:00'))).toBe(2);
  expect(days(at('2027-01-31', '16:00', '23:30'), at('2027-02-01', '00:30', '02:00'))).toBe(1);
  expect(days()).toBe(0);
});
