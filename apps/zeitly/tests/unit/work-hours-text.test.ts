import { describe, expect, it } from 'vitest';
import { parseDayTimes, parseWorkDays } from '@/domain/work-days';

/** Hours of the day as lists from offices have them. */
describe('working days with their times', () => {
  const read = (text: string) => {
    const r = parseDayTimes(text);
    return r && Object.fromEntries(Object.entries(r).map(([d, x]) => [d, `${x.from}-${x.to}`]));
  };
  it('reads days and times together', () => {
    expect(read('Mo/Mi/Fr 7:30-13:00, Di+Do 12:00-18:30')).toEqual({ 1: '07:30-13:00', 3: '07:30-13:00', 5: '07:30-13:00', 2: '12:00-18:30', 4: '12:00-18:30' });
    expect(read('Mo-Do 8-16:30; Fr 8-13')).toEqual({ 1: '08:00-16:30', 2: '08:00-16:30', 3: '08:00-16:30', 4: '08:00-16:30', 5: '08:00-13:00' });
    expect(read('Montag bis Mittwoch 7.30 bis 13 Uhr')).toEqual({ 1: '07:30-13:00', 2: '07:30-13:00', 3: '07:30-13:00' });
    expect(read('Mo 8:00–12:00 Uhr\nDi 8:00–12:00 Uhr')).toEqual({ 1: '08:00-12:00', 2: '08:00-12:00' });
  });
  it('reads nothing it does not understand, and nothing without times', () => {
    for (const text of ['Mo-Fr', 'nach Plan', '8-16', 'Mo 8-16 oder 12-20', 'Mo 8-12 und 13-17', 'Mo 25-30', 'Mo 16-8', 'Mo 8-12, Mo 13-17', 'Mo-Fr 38,5 h', '']) expect(parseDayTimes(text), text).toBeNull();
  });
  it('the days alone come out of such a text as well', () => {
    expect(parseWorkDays('Mo/Mi/Fr 7:30-13:00, Di+Do 12:00-18:30')).toEqual([1, 2, 3, 4, 5]);
    expect(parseWorkDays('Di, Do 8-13')).toEqual([2, 4]);
    expect(parseWorkDays('Mo 25-30')).toBeNull();
  });
});
