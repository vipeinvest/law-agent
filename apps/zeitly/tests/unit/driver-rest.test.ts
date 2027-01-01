import { describe, expect, it } from 'vitest';
import { evaluatePeriod, liveHints, restingUntil } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type TimeEntry } from '@/domain/types';
import { addDays, localDateTimeToInstant } from '@/domain/time';

/** Drivers of trucks above 3.5 t: nine hours of rest are enough three times between two weekly rests (EC 561/2006 Art 8), and after nine hours of work the break is longer (AZG § 13c). */
const TZ = 'Europe/Vienna';
let seq = 0;
const work = (date: string, time: string, breakMinutes = 60): TimeEntry => {
  const [start, end] = time.split('-');
  return { id: `d${++seq}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, start, TZ), endAt: localDateTimeToInstant(end <= start ? addDays(date, 1) : date, end, TZ), breakMinutes, durationMinutes: null, type: 'work', location: 'field', projectId: null, note: null } as unknown as TimeEntry;
};
const rules = { ...DEFAULT_RULES, weekendWork: true };
const month = (entries: TimeEntry[], emp: Partial<Employment> = {}) =>
  evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules, employment: { ...DEFAULT_EMPLOYMENT, euDriver: true, ...emp }, entries, absences: [], balanceStartMinutes: 0, now: '2027-03-01T08:00:00Z' });
const found = (code: string, r: ReturnType<typeof month>) => r.violations.filter((x) => x.code === code).map((x) => `${x.date} ${x.severity} ${x.minutes ?? ''}`.trim());
/** Monday to Friday, 9.5 hours from one tour to the next. */
const week = (monday: string) => [0, 1, 2, 3, 4].map((i) => work(addDays(monday, i), '06:00-20:30', 150));

describe('the daily rest of truck drivers', () => {
  it('may be nine hours three times between two weekly rests', () => {
    expect(found('REST_TOO_SHORT', month(week('2026-12-07')))).toEqual(['2026-12-11 error 90']);
    expect(found('REST_TOO_SHORT', month(week('2026-12-07'), { euDriver: false }))).toHaveLength(4);
  });
  it('counts anew after the weekend, and not after a day without times', () => {
    const two = [...week('2026-12-07'), ...week('2026-12-14')];
    expect(found('REST_TOO_SHORT', month(two))).toEqual(['2026-12-11 error 90', '2026-12-18 error 90']);
    const untimed = [0, 1, 2].map((i) => two[i]).concat([{ ...work('2026-12-10', '06:00-20:30'), startAt: null, endAt: null, durationMinutes: 480 } as TimeEntry, work('2026-12-11', '06:00-20:30', 150), work('2026-12-12', '06:00-12:00', 0), work('2026-12-13', '06:00-08:00', 0)]);
    // two short ones, the day without times, one more
    expect(found('REST_TOO_SHORT', month(untimed))).toEqual([]);
    expect(found('REST_TOO_SHORT', month([...untimed.slice(0, -2), work('2026-12-12', '06:00-20:30', 150), work('2026-12-13', '06:00-08:00', 0)]))).toEqual(['2026-12-13 error 90']);
  });
  it('names the limit that was broken', () => {
    const text = (entries: TimeEntry[], emp = {}) => month(entries, emp).violations.find((x) => x.code === 'REST_TOO_SHORT');
    expect(text(week('2026-12-07'))).toMatchObject({ message: 'Nur 9:30 h Ruhezeit seit dem Vortag, zum 4. Mal seit der letzten Wochenruhe. Weniger als 11:00 h sind beim Lenken höchstens dreimal erlaubt.', legalRef: 'VO (EG) 561/2006 Art 8' });
    const short = [work('2026-12-08', '08:00-23:00', 150), work('2026-12-09', '07:30-12:00', 0)];
    expect(text(short)).toMatchObject({ message: 'Nur 8:30 h Ruhezeit seit dem Vortag. Beim Lenken sind es 11:00 h, höchstens dreimal zwischen zwei Wochenruhen 9:00 h.', minutes: 150 });
  });
  it('in two parts of three and nine hours it is a full one', () => {
    const split = [0, 1, 2, 3, 4].flatMap((i) => [work(addDays('2026-12-07', i), '06:00-11:00', 0), work(addDays('2026-12-07', i), '14:30-20:30', 0)]);
    expect(found('REST_TOO_SHORT', month(split))).toEqual([]);
  });
  it('is eleven and nine hours, whatever shorter rest the company has agreed for the others', () => {
    const tours = (time: string) => [0, 1, 2, 3, 4].map((i) => work(addDays('2026-12-07', i), time, 150));
    const under = (minDailyRestMinutes: number, entries: TimeEntry[]) =>
      found('REST_TOO_SHORT', evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: { ...rules, minDailyRestMinutes }, employment: { ...DEFAULT_EMPLOYMENT, euDriver: true }, entries, absences: [], balanceStartMinutes: 0, now: '2027-03-01T08:00:00Z' }));
    expect(under(600, tours('06:00-19:45'))).toEqual(['2026-12-11 error 45']);
    // in two parts of a day with a short rest in between, and a full one after it
    expect(under(480, [work('2026-12-08', '06:00-10:00', 0), work('2026-12-08', '18:30-21:00', 0), work('2026-12-09', '08:00-12:00', 0)])).toEqual([]);
    expect(under(480, tours('06:00-21:30').slice(0, 2))).toEqual(['2026-12-08 error 150']);
  });
  it('also within one day it is a rest that counts, not a part of three hours', () => {
    const four = week('2026-12-07').slice(0, 4);
    expect(found('REST_TOO_SHORT', month([...four, work('2026-12-11', '07:30-09:00', 0), work('2026-12-11', '18:30-20:00', 0)]))).toEqual(['2026-12-11 error 90']);
    expect(found('REST_TOO_SHORT', month([...four.slice(1), work('2026-12-11', '07:30-09:00', 0), work('2026-12-11', '18:30-20:00', 0)]))).toEqual([]);
  });
  it('is the one for drivers also where others may rest shorter after split shifts', () => {
    const day = (next: string) => [work('2026-12-08', '07:00-11:00', 0), work('2026-12-08', '15:00-22:30', 30), work('2026-12-09', next, 0)];
    const codes = (next: string) => month(day(next), { splitRest: true }).violations.filter((x) => /REST/.test(x.code) && !x.code.startsWith('WEEKLY')).map((x) => `${x.code} ${x.severity}`);
    expect([codes('07:00-12:00'), codes('08:00-12:00')]).toEqual([['REST_TOO_SHORT error'], []]);
  });
  it('stays eleven hours or more for somebody under 18', () => {
    expect(found('REST_TOO_SHORT', month(week('2026-12-07'), { birthDate: '2009-06-01' })).length + found('YOUTH_REST', month(week('2026-12-07'), { birthDate: '2009-06-01' })).length).toBeGreaterThan(0);
  });
});

describe('the break of drivers', () => {
  it('is 45 minutes after more than nine hours', () => {
    const on = (time: string, minutes: number, emp = {}) => found('BREAK_MISSING', month([work('2026-12-08', time, minutes)], emp));
    expect(on('06:00-16:00', 30)).toEqual(['2026-12-08 error 15']);
    expect(on('06:00-16:00', 45)).toEqual([]);
    expect(on('06:00-15:30', 30)).toEqual([]);
    expect(on('06:00-16:00', 30, { euDriver: false })).toEqual([]);
  });
  it('is asked for while the clock runs', () => {
    expect(liveHints(541, 30, rules, false, undefined, 0, 0, true)[0]).toBe('Pause fällig: Wer lenkt, braucht bei mehr als 9 Stunden Arbeit mindestens 45 Minuten Ruhepause (AZG § 13c).');
    expect(liveHints(541, 45, rules, false, undefined, 0, 0, true).some((h) => h.startsWith('Pause'))).toBe(false);
    expect(liveHints(541, 30, rules, false).some((h) => h.startsWith('Pause'))).toBe(false);
  });
});

it('says when a driver may go on: after nine hours while there are any left', () => {
  const now = (n: number) => restingUntil(week('2026-12-07').slice(0, n), { ...DEFAULT_EMPLOYMENT, euDriver: true }, rules, undefined, localDateTimeToInstant(addDays('2026-12-07', n - 1), '20:31', TZ), localDateTimeToInstant(addDays('2026-12-07', n), '05:00', TZ));
  const at = (day: string, h: string) => localDateTimeToInstant(day, h, TZ);
  const plain = (x: string | null) => x && new Date(x).toISOString();
  expect(plain(now(3))).toBe(new Date(at('2026-12-10', '05:30')).toISOString());
  const four = week('2026-12-07').slice(0, 4);
  expect(plain(restingUntil(four, { ...DEFAULT_EMPLOYMENT, euDriver: true }, rules, undefined, at('2026-12-10', '20:31'), at('2026-12-11', '05:00')))).toBe(new Date(at('2026-12-11', '07:30')).toISOString());
});

it('counts the rests between tours, not between dates, and only those of nine hours and more', () => {
  const at = (day: string, h: string) => localDateTimeToInstant(day, h, TZ);
  const until = (entries: TimeEntry[], now: string, next: string) => ((x) => x && new Date(x).toISOString())(restingUntil(entries, { ...DEFAULT_EMPLOYMENT, euDriver: true }, rules, undefined, now, next));
  // four nights, each booked in two parts
  const nights = [0, 1, 2, 3].flatMap((i) => [work(addDays('2026-12-07', i), '14:30-23:50', 30), work(addDays('2026-12-08', i), '00:20-05:00', 0)]);
  expect(until(nights, at('2026-12-11', '05:01'), at('2026-12-11', '14:30'))).toBe(new Date(at('2026-12-11', '16:00')).toISOString());
  expect(until(nights.slice(0, 6), at('2026-12-10', '05:01'), at('2026-12-10', '13:00'))).toBe(new Date(at('2026-12-10', '14:00')).toISOString());
  // three rests of eight hours are broken rules, not the short ones that are allowed
  const long = [0, 1, 2, 3].map((i) => work(addDays('2026-12-07', i), '06:00-22:00', 150));
  expect(until(long, at('2026-12-10', '22:01'), at('2026-12-11', '06:00'))).toBe(new Date(at('2026-12-11', '07:00')).toISOString());
});
