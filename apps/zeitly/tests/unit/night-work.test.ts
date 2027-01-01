import { expect, it } from 'vitest';
import { nightsOf } from '@/domain/night-work';

const at = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`).toISOString();
const piece = (d1: string, from: string, d2: string, to: string, breakMinutes = 0) => ({ startAt: at(d1, from), endAt: at(d2, to), breakMinutes });
const nights = (...p: Array<ReturnType<typeof piece>>) => nightsOf(p, 'Europe/Vienna');

it('a night counts with three hours of work between 22 and 5, under the day on which it begins', () => {
  expect(nights(piece('2026-12-21', '22:00', '2026-12-22', '06:00', 30))).toEqual(['2026-12-21']);
  expect(nights(piece('2026-12-21', '17:00', '2026-12-22', '01:00'))).toEqual(['2026-12-21']);
  expect(nights(piece('2026-12-21', '17:00', '2026-12-22', '00:59'))).toEqual([]);
  // the baker who begins at two belongs to the night before
  expect(nights(piece('2026-12-22', '02:00', '2026-12-22', '10:00'))).toEqual(['2026-12-21']);
  expect(nights(piece('2026-12-22', '03:00', '2026-12-22', '11:00'))).toEqual([]);
});
it('the bookings of one night count together, and two nights on one day are two', () => {
  expect(nights(piece('2026-12-21', '22:00', '2026-12-21', '23:30'), piece('2026-12-22', '00:00', '2026-12-22', '01:30'))).toEqual(['2026-12-21']);
  expect(nights(piece('2026-12-22', '00:00', '2026-12-22', '06:00'), piece('2026-12-22', '22:00', '2026-12-23', '06:00'))).toEqual(['2026-12-21', '2026-12-22']);
});
it('a break whose time is known is no work, one that is not is taken from the rest first', () => {
  const p = piece('2026-12-21', '20:00', '2026-12-22', '01:00');
  expect(nights({ ...p, breakMinutes: 30 })).toEqual(['2026-12-21']);
  expect(nightsOf([{ ...p, breakMinutes: 30, breaks: [{ start: at('2026-12-21', '23:00'), end: at('2026-12-21', '23:30') }] }], 'Europe/Vienna')).toEqual([]);
});
