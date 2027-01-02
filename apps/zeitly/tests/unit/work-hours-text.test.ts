import { describe, expect, it } from 'vitest';
import { parseDayLengths, parseDayTimes, parseWorkDays } from '@/domain/work-days';

/** Hours of the day as lists from offices have them. */
describe('working days with their times', () => {
  const read = (text: string) => {
    const r = parseDayTimes(text);
    return r && Object.fromEntries(Object.entries(r).map(([d, x]) => [d, x.map((w) => `${w.from}-${w.to}`).join(' ')]));
  };
  it('reads days and times together', () => {
    expect(read('Mo/Mi/Fr 7:30-13:00, Di+Do 12:00-18:30')).toEqual({ 1: '07:30-13:00', 3: '07:30-13:00', 5: '07:30-13:00', 2: '12:00-18:30', 4: '12:00-18:30' });
    expect(read('Mo-Do 8-16:30; Fr 8-13')).toEqual({ 1: '08:00-16:30', 2: '08:00-16:30', 3: '08:00-16:30', 4: '08:00-16:30', 5: '08:00-13:00' });
    expect(read('Montag bis Mittwoch 7.30 bis 13 Uhr')).toEqual({ 1: '07:30-13:00', 2: '07:30-13:00', 3: '07:30-13:00' });
    expect(read('Mo 8:00–12:00 Uhr\nDi 8:00–12:00 Uhr')).toEqual({ 1: '08:00-12:00', 2: '08:00-12:00' });
  });
  it('reads nothing it does not understand, and nothing without times', () => {
    for (const text of ['Mo-Fr', 'nach Plan', '8-16', 'Mo 8-16 oder 12-20', 'Mo 25-30', 'Mo 16-8', 'Mo 8-12, Mo 11-17', 'und 8-12', 'Mo-Fr 38,5 h', '']) expect(parseDayTimes(text), text).toBeNull();
  });
  it('reads a day in two parts, as in cleaning early and late', () => {
    expect(read('Mo-Fr 17-20, Mo-Fr 5-8')).toEqual(Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, '05:00-08:00 17:00-20:00'])));
    for (const text of ['Mo 8-12 und 13-17', 'Mo 8-12, 13-17', 'Mo 8-12 + 13-17 Uhr', 'Mo 8-12, Mo 13-17']) expect(read(text), text).toEqual({ 1: '08:00-12:00 13:00-17:00' });
    // one week this and one week that, or more than a day may have
    for (const text of ['Mo-Fr 6-14 / 14-22', 'Mo-Fr 6-14, 14-22', 'Mo-Fr 6-14 und 14-22', 'Mo-Fr 6-10 / 14-18']) expect(read(text), text).toBeNull();
    expect(read('Mo-Do 8-12 und 13-17, Fr 8-12')).toMatchObject({ 4: '08:00-12:00 13:00-17:00', 5: '08:00-12:00' });
  });
  it('reads how long the days are', () => {
    for (const [text, days] of [
      ['Mo, Mi, Fr 5 Std', { 1: 300, 3: 300, 5: 300 }],
      ['Mo-Do 8,5 h; Fr 4:30 h', { 1: 510, 2: 510, 3: 510, 4: 510, 5: 270 }],
      ['Mo–Fr je 4 Stunden', { 1: 240, 2: 240, 3: 240, 4: 240, 5: 240 }],
      ['Di + Do 3h pro Tag', { 2: 180, 4: 180 }],
      ['Mo-Do 10 h', { 1: 600, 2: 600, 3: 600, 4: 600 }], ['Di, Do je 10 h', { 2: 600, 4: 600 }], ['Mo, Mi 7,50 h', { 1: 450, 3: 450 }], ['Sa 9 h', { 6: 540 }],
      // longer than any day may be, or as likely the hours of the week
      ['Mo, Mi, Fr 15 Std', null], ['Di, Do 20 Std', null], ['Mo 38,5 h', null], ['Di, Do 10 Std', null], ['Mo, Mi, Fr 12 h', null], ['Mo, Di je 13 h', null],
      // half past seven, or 7.3 hours
      ['Mo-Fr 7.30 h', null], ['Mo-Fr 7,15 h', null],
      // of the week, or nobody can tell
      ['Mo-Fr 38,5 h', null], ['Mo-Fr 10 h', null], ['Mo-Fr 5 h pro Woche', null], ['Mo 5 h, Mo 3 h', null], ['5 Std', null], ['Mo 5', null], ['Mo 0 h', null],
    ] as const) expect(parseDayLengths(text), text).toEqual(days);
    expect(parseWorkDays('Mo, Mi, Fr 5 Std')).toEqual([1, 3, 5]);
  });
  it('the days alone come out of such a text as well', () => {
    // which days is clear also where the length is not
    for (const text of ['Di, Do 9 h', 'Di, Do 10 Std', 'Di, Do 20 Std', 'Di, Do 7.30 h', 'Di, Do 7-12/13-18', 'Di, Do 6-14 / 14-22', 'Di, Do 6-22']) expect(parseWorkDays(text), text).toEqual([2, 4]);
    expect(parseWorkDays('Mo 38,5 h')).toBeNull();
    expect(parseDayTimes('Di, Do 6-22')).toBeNull();
    expect(parseDayTimes('Di, Do 6-19')).not.toBeNull();
    expect(parseWorkDays('Mo/Mi/Fr 7:30-13:00, Di+Do 12:00-18:30')).toEqual([1, 2, 3, 4, 5]);
    expect(parseWorkDays('Di, Do 8-13')).toEqual([2, 4]);
    expect(parseWorkDays('Mo 25-30')).toBeNull();
  });
});
