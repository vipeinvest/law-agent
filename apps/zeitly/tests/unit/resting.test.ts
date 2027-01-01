import { describe, expect, it } from 'vitest';
import { evaluatePeriod, restingUntil } from '@/domain/rules';
import { addDays, localDateTimeToInstant, toISODate } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type TimeEntry } from '@/domain/types';
import { fmtTime } from '@/lib/format';

/** Whoever worked late hears right away from when on they may start again, not the day after that it was too early (AZG §§ 12, 20a). */
const TZ = 'Europe/Vienna';
let seq = 0;
const book = (type: TimeEntry['type']) => (date: string, ...times: string[]): TimeEntry[] =>
  times.map((t) => {
    const [start, end] = t.split('-');
    return { id: `r${++seq}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, start, TZ), endAt: localDateTimeToInstant(end <= start ? addDays(date, 1) : date, end, TZ), breakMinutes: 0, durationMinutes: null, type, location: 'field', projectId: null };
  }) as TimeEntry[];
const [work, duty] = [book('work'), book('oncall')];
const until = (entries: TimeEntry[], now: string, emp: Partial<Employment> = {}, next: string | null = null) => {
  const [date, time] = now.split(' ');
  const r = restingUntil(entries, { ...DEFAULT_EMPLOYMENT, ...emp }, DEFAULT_RULES, undefined, localDateTimeToInstant(date, time, TZ), next && localDateTimeToInstant(next.split(' ')[0], next.split(' ')[1], TZ));
  if (!r) return null;
  return `${toISODate(r, TZ)} ${fmtTime(r, TZ)}`;
};
const regular = [...work('2026-12-14', '07:00-15:45'), ...work('2026-12-15', '07:00-15:45')];

describe('how long the rest lasts', () => {
  it('a usual day needs no word about it', () => {
    expect(until(regular, '2026-12-15 16:00')).toBeNull();
    expect(until([], '2026-12-15 16:00')).toBeNull();
  });
  it('a late evening moves the next start', () => {
    const late = [...regular, ...work('2026-12-15', '18:00-22:30')];
    expect(until(late, '2026-12-15 22:31')).toBe('2026-12-16 09:30');
    expect(until(late, '2026-12-16 09:31')).toBeNull(); // over
  });
  it('before a free weekend it does not matter, unless there is a shift', () => {
    const friday = [...regular, ...work('2026-12-18', '07:00-15:00', '18:00-22:30')];
    expect(until(friday, '2026-12-18 22:31')).toBeNull();
    expect(until(friday, '2026-12-18 22:31', {}, '2026-12-19 08:00')).toBe('2026-12-19 09:30');
  });
  it('a call-out in the night: eight hours at a stretch are enough', () => {
    const night = [...regular, ...duty('2026-12-15', '16:00-07:00'), ...work('2026-12-15', '22:30-01:15')];
    expect(until(night, '2026-12-16 01:20')).toBe('2026-12-16 09:15');
    // eight hours were over before it
    expect(until([...regular, ...duty('2026-12-15', '16:00-07:00'), ...work('2026-12-16', '00:15-01:15')], '2026-12-16 01:20')).toBeNull();
    // somebody who was not on call needs all eleven
    expect(until([...regular, ...work('2026-12-15', '22:30-01:15')], '2026-12-16 01:20')).toBe('2026-12-16 12:15');
  });
  it('goes by the next shift, or else by when the person usually begins', () => {
    const bakery = [...work('2026-12-14', '02:00-10:00'), ...work('2026-12-15', '02:00-16:00')];
    expect(until(bakery, '2026-12-15 16:05')).toBe('2026-12-16 03:00');
    expect(until(bakery, '2026-12-15 16:05', {}, '2026-12-16 06:00')).toBeNull();
    expect(until(regular, '2026-12-15 16:00', {}, '2026-12-16 02:00')).toBe('2026-12-16 02:45');
  });
  it('is longer under 18, shorter after split shifts in the kitchen, and nothing for executives', () => {
    const late = [...regular, ...work('2026-12-15', '19:00-21:00')];
    expect(until(late, '2026-12-15 21:05', { birthDate: '2009-05-30' })).toBe('2026-12-16 09:00');
    expect(until([...work('2026-12-14', '09:00-14:00'), ...work('2026-12-15', '09:00-14:00', '18:00-23:30')], '2026-12-15 23:35', { splitRest: true })).toBeNull();
    expect(until(late, '2026-12-15 21:05', { azgExempt: true })).toBeNull();
  });
});

describe('the word on the phone and the check of the month', () => {
  const day = '2026-12-16';
  const errors = (entries: TimeEntry[], emp: Partial<Employment>) =>
    evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: DEFAULT_RULES, employment: { ...DEFAULT_EMPLOYMENT, ...emp }, entries, absences: [], balanceStartMinutes: 0, now: '2027-01-05T08:00:00Z' })
      .violations.filter((x) => x.date === day && x.severity === 'error' && ['REST_TOO_SHORT', 'YOUTH_REST'].includes(x.code)).length;
  const startingAt = (instant: string): TimeEntry => ({ ...work(day, '12:00-13:00')[0], startAt: instant, endAt: new Date(new Date(instant).getTime() + 9 * 3600_000).toISOString() }); // long enough not to be a call-out itself
  const nights: Array<[string, string, Partial<Employment>, TimeEntry[]]> = [
    ['a late evening', '2026-12-15 23:00', {}, work('2026-12-15', '07:00-15:45', '18:00-22:30')],
    ['a call-out before midnight', '2026-12-15 23:59', {}, [...work('2026-12-15', '07:00-15:45', '20:00-23:10'), ...duty('2026-12-15', '16:00-07:00')]],
    ['a call-out after midnight', '2026-12-16 01:16', {}, [...work('2026-12-15', '07:00-15:45'), ...duty('2026-12-15', '16:00-07:00'), ...work('2026-12-15', '22:30-01:15')]],
    ['two call-outs', '2026-12-16 03:31', {}, [...work('2026-12-15', '07:00-15:45', '18:00-19:00'), ...duty('2026-12-15', '16:00-07:00'), ...work('2026-12-16', '02:30-03:30')]],
    ['a call-out after eight hours of rest', '2026-12-16 02:00', {}, [...work('2026-12-15', '09:00-17:00'), ...duty('2026-12-15', '17:00-07:00'), ...work('2026-12-16', '01:10-02:00')]],
    ['somebody of sixteen', '2026-12-15 21:05', { birthDate: '2010-05-30' }, work('2026-12-15', '12:00-20:00')],
  ];
  for (const [name, now, emp, entries] of nights)
    it(`agree after ${name}`, () => {
      const r = until(entries, now, emp, '2026-12-16 03:55')!;
      const over = localDateTimeToInstant(day, r.split(' ')[1], TZ);
      const early = new Date(new Date(over).getTime() - 60_000).toISOString();
      expect([r.split(' ')[0], errors([...entries, startingAt(over)], emp), errors([...entries, startingAt(early)], emp)]).toEqual([day, 0, 1]);
    });
});
