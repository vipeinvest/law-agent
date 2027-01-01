import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type TimeEntry } from '@/domain/types';
import { addDays, localDateTimeToInstant } from '@/domain/time';
import { orgRules, userEmployment } from '@/lib/org';

/** Split shifts in kitchens and service: eight hours of rest are enough if it is made up for (AZG § 12 Abs 2a), and replacement rest (ARG § 6). */
const TZ = 'Europe/Vienna';
let seq = 0;
const work = (date: string, ...times: string[]): TimeEntry[] =>
  times.map((t) => {
    const [start, end] = t.split('-');
    return { id: `s${++seq}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, start, TZ), endAt: localDateTimeToInstant(end <= start ? addDays(date, 1) : date, end, TZ), breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' };
  });
const month = (entries: TimeEntry[], emp: Partial<Employment> = {}, now = '2027-03-01T08:00:00Z', m = 12) =>
  evaluatePeriod({ userId: 'u1', year: 2026, month: m, rules: { ...DEFAULT_RULES, weekendWork: true }, employment: { ...DEFAULT_EMPLOYMENT, splitRest: true, ...emp }, entries, absences: [], balanceStartMinutes: 0, now });
const rest = (r: ReturnType<typeof month>) => r.violations.filter((x) => ['REST_TOO_SHORT', 'SPLIT_REST'].includes(x.code)).map((x) => `${x.date} ${x.code} ${x.severity} ${x.minutes ?? ''}`.trim());

describe('split shifts in kitchen and service', () => {
  const split = (date: string) => work(date, '10:00-14:00', '18:00-23:30');
  it('may have a shorter rest afterwards, which a longer one makes up for', () => {
    // 9.5 hours after the first day, then a free evening
    const days = [...split('2026-12-08'), ...work('2026-12-09', '09:00-15:00'), ...work('2026-12-10', '09:00-15:00')];
    expect(rest(month(days))).toEqual([]);
    expect(rest(month(days, { splitRest: false }))).toEqual(['2026-12-09 REST_TOO_SHORT error 90']);
  });
  it('is a split day, too, when the long break stands in one booking', () => {
    const one = (breaks: object) => work('2026-12-08', '10:00-23:30').map((e) => ({ ...e, ...breaks }));
    const at = (h: string) => localDateTimeToInstant('2026-12-08', h, TZ);
    const next = work('2026-12-09', '09:00-15:00');
    for (const breaks of [{ breakMinutes: 240 }, { breakMinutes: 240, breaks: [{ start: at('14:00'), end: at('18:00') }] }])
      expect(rest(month([...one(breaks), ...next]))).toEqual(['2026-12-09 SPLIT_REST warn 90']);
    // two breaks of two hours are none of three
    expect(rest(month([...one({ breakMinutes: 240, breaks: [{ start: at('12:00'), end: at('14:00') }, { start: at('18:00'), end: at('20:00') }] }), ...next]))).toEqual(['2026-12-09 REST_TOO_SHORT error 90']);
  });
  it('tells once what is still open, and since when it is late', () => {
    const days = ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'].flatMap((d) => work(d, '09:00-14:00', '18:00-23:30'));
    const at = (now: string) => month(days, {}, now).violations.filter((x) => x.code === 'SPLIT_REST');
    const [open, ...more] = at('2026-12-12T07:00:00Z');
    expect(more).toEqual([]);
    // three times 9.5 h
    expect(open).toMatchObject({ date: '2026-12-11', severity: 'info', minutes: 270, message: 'Nach geteilten Diensten war die Ruhezeit 3-mal kürzer als 11:00 h. 4:30 h davon sind noch durch längere Ruhezeiten auszugleichen, die ersten bis 6.1.2027.' });
    // at home since then
    expect(at('2026-12-14T07:00:00Z')).toEqual([]);
    // every day like that for more than four weeks
    const on = Array.from({ length: 35 }, (_, i) => addDays('2026-11-23', i)).flatMap((d) => work(d, '09:00-14:00', '18:00-23:30'));
    const late = (now: string) => month(on, {}, now, 11).violations.filter((x) => x.code === 'SPLIT_REST').map((x) => [x.severity, x.minutes]);
    expect([late('2026-12-20T07:00:00Z'), late('2026-12-28T07:00:00Z')]).toEqual([[['info', 630]], [['warn', 630]]]);
    // long after it, the time at home that followed is known as well, but not beyond what was looked at
    expect(late('2027-06-01T07:00:00Z')).toEqual([['warn', 630]]);
  });
  it('the weekly rest is no longer daily rest', () => {
    const week = [...split('2026-12-08'), ...work('2026-12-09', '09:00-14:00', '18:00-23:30')];
    // 36 hours and the 11 of the day end on the third morning
    expect(rest(month([...week, ...work('2026-12-11', '22:00-23:00')]))).toEqual(['2026-12-09 SPLIT_REST warn 90']);
    expect(rest(month([...week, ...work('2026-12-12', '09:00-10:00')]))).toEqual([]);
  });
  it('eight hours are the least, and only after a split day', () => {
    expect(rest(month([...work('2026-12-08', '10:00-14:00', '18:00-23:30'), ...work('2026-12-09', '07:00-12:00')]))).toEqual(['2026-12-09 REST_TOO_SHORT error 210']);
    expect(rest(month([...work('2026-12-08', '15:00-23:30'), ...work('2026-12-09', '09:00-14:00', '18:00-20:00')]))).toEqual(['2026-12-09 REST_TOO_SHORT error 90']);
    // two hours in between are a long break
    expect(rest(month([...work('2026-12-08', '12:00-16:00', '18:00-23:30'), ...work('2026-12-09', '09:00-14:00')]))).toEqual(['2026-12-09 REST_TOO_SHORT error 90']);
  });
  it('applies to the departments that the company names', () => {
    const rules = (splitRestFor: string[]) => orgRules({ settings: { splitRestFor }, time_zone: TZ } as never);
    const of = (department_id: string | null, r: string[]) => userEmployment({ employment: null, department_id } as never, rules(r)).splitRest ?? false;
    expect([of('k', ['k']), of('r', ['k']), of(null, ['k']), of(null, ['all']), of('k', [])]).toEqual([true, false, false, true, false]);
  });
});

describe('replacement rest', () => {
  const said = (r: ReturnType<typeof month>) => r.violations.filter((x) => x.code === 'REPLACEMENT_REST').map((x) => `${x.date} ${x.severity} ${x.minutes} ${x.message}`);
  const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i)).flatMap((d) => work(d, '08:00-14:00'));
  it('is as long as the work in the 36 hours before the next week', () => {
    // from Saturday 20:00 to Monday 8:00: only the Sunday lies in it
    expect(said(month(days('2026-12-07', 14)))).toEqual(['2026-12-13 info 360 Gearbeitet statt Wochenruhe: In der Woche danach stehen 6:00 h bezahlte Ersatzruhe zu.']);
    expect(said(month([...days('2026-12-07', 7), ...work('2026-12-14', '00:00-06:00')]))[0]).toContain('info 480');
  });
  it('is not named while nobody knows when the next week begins, or when there was a rest', () => {
    expect(said(month(days('2026-12-07', 7)))).toEqual([]);
    expect(said(month([...days('2026-12-07', 5), ...days('2026-12-14', 1)]))).toEqual([]);
  });
});
