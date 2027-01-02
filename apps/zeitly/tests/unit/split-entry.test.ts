import { expect, it } from 'vitest';
import { splitBooking } from '@/domain/split-entry';

const at = (t: string) => `2026-09-07T${t}:00.000Z`;
const short = (r: ReturnType<typeof splitBooking>) => r?.map((x) => [x.startAt?.slice(11, 19) ?? null, x.endAt?.slice(11, 19) ?? null, x.breakMinutes, x.durationMinutes]);
const day = { startAt: at('08:00'), endAt: at('16:30'), breakMinutes: 30, breaks: null, durationMinutes: null };

it('what is left comes first, then the parts one after the other', () => {
  expect(short(splitBooking(day, [120, 60]))).toEqual([['08:00:00', '13:30:00', 30, null], ['13:30:00', '15:30:00', 0, null], ['15:30:00', '16:30:00', 0, null]]);
});
it('a break with its times stays where it was', () => {
  const noon = { ...day, breaks: [{ start: at('12:00'), end: at('12:30') }] };
  expect(splitBooking(noon, [300])).toEqual([
    { startAt: at('08:00'), endAt: at('11:00'), breakMinutes: 0, breaks: null, durationMinutes: null },
    { startAt: at('11:00'), endAt: at('16:30'), breakMinutes: 30, breaks: noon.breaks, durationMinutes: null },
  ]);
  // right at the break it stays written down with the part before it
  expect(short(splitBooking(noon, [240]))).toEqual([['08:00:00', '12:30:00', 30, null], ['12:30:00', '16:30:00', 0, null]]);
  expect(short(splitBooking(noon, [240, 240]))).toEqual([['08:00:00', '12:30:00', 30, null], ['12:30:00', '16:30:00', 0, null]]);
});
it('with nothing left a break without times goes to the longest part', () => {
  expect(short(splitBooking(day, [120, 360]))).toEqual([['08:00:00', '10:00:00', 0, null], ['10:00:00', '16:30:00', 30, null]]);
});
it('the seconds of a stamp stay with what is left', () => {
  const stamp = { ...day, startAt: '2026-09-07T08:00:40.000Z', endAt: '2026-09-07T12:00:10.000Z', breakMinutes: 0 };
  expect(short(splitBooking(stamp, [60]))).toEqual([['08:00:40', '11:00:10', 0, null], ['11:00:10', '12:00:10', 0, null]]);
  // 4:00 as the app shows it: all of it can be given away
  expect(short(splitBooking(stamp, [60, 180]))).toEqual([['08:00:40', '09:00:10', 0, null], ['09:00:10', '12:00:10', 0, null]]);
  expect(splitBooking(stamp, [60, 181])).toBeNull();
});
it('only lengths are divided as lengths', () => {
  expect(short(splitBooking({ startAt: null, endAt: null, breakMinutes: 0, breaks: null, durationMinutes: 480 }, [90, 30]))).toEqual([[null, null, 0, 360], [null, null, 0, 90], [null, null, 0, 30]]);
  expect(splitBooking({ startAt: null, endAt: null, breakMinutes: 0, breaks: null, durationMinutes: 60 }, [61])).toBeNull();
});
