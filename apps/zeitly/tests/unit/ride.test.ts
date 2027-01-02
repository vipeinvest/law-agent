import { describe, expect, it } from 'vitest';
import { evaluatePeriod, liveHints } from '@/domain/rules';
import { localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type EntryType, type OrgRules, type TimeEntry } from '@/domain/types';

const at = (day: number, from: string, to: string, type: EntryType = 'work', breakMinutes = 0): TimeEntry => {
  const date = `2026-12-${day}`;
  return { id: `${date}${from}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, from, 'Europe/Vienna'), endAt: localDateTimeToInstant(date, to, 'Europe/Vienna'), breakMinutes, durationMinutes: null, type, location: 'field', projectId: null, note: null, source: 'manual', status: 'open' };
};
/** To the site and back, 2:15 h each way, with 9 h of work there. */
const trip = (day: number, type: EntryType) => [at(day, '05:30', '07:45', type), at(day, '07:45', '17:15', 'work', 30), at(day, '17:15', '19:30', type)];
const month = (entries: TimeEntry[], rules: OrgRules = DEFAULT_RULES) => evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules, employment: DEFAULT_EMPLOYMENT, entries, absences: [], balanceStartMinutes: 0, now: '2027-01-02T06:00:00.000Z' });
const codes = (r: ReturnType<typeof month>) => r.violations.map((v) => v.code).filter((c) => /MAX|NORMAL_DAILY/.test(c));

describe('travel without driving (§ 20b AZG)', () => {
  it('counts as time and overtime like other travel, and is told apart', () => {
    const [driver, passenger] = [month(trip(17, 'travel')), month(trip(17, 'ride'))];
    for (const key of ['workedMinutes', 'travelMinutes', 'overtimeMinutes', 'balanceEndMinutes'] as const) expect(passenger[key], key).toBe(driver[key]);
    expect([driver.rideMinutes ?? 0, passenger.rideMinutes]).toEqual([0, 270]);
    expect(passenger.days.find((d) => d.date === '2026-12-17')).toMatchObject({ workedMinutes: 810, travelMinutes: 270 });
  });
  it('may go beyond the limits of a day and a week, driving may not', () => {
    expect(codes(month(trip(17, 'travel')))).toEqual(['DAILY_MAX_EXCEEDED']);
    expect(codes(month(trip(17, 'ride')))).toEqual([]);
    const week = (type: EntryType) => codes(month([14, 15, 16, 17, 18].flatMap((d) => trip(d, type))));
    expect(week('travel')).toContain('WEEKLY_MAX_EXCEEDED');
    expect(week('ride')).toEqual([]);
  });
  it('the work itself has the same limit, and the message says how much it was', () => {
    const r = month([at(17, '04:00', '06:00', 'ride'), at(17, '06:00', '19:30', 'work', 30)]);
    expect(codes(r)).toEqual(['DAILY_MAX_EXCEEDED']);
    expect(r.violations.find((v) => v.code === 'DAILY_MAX_EXCEEDED')).toMatchObject({ minutes: 60, message: expect.stringContaining('13:00 h') });
  });
  it('the clock does not tell a passenger to stop', () => {
    expect(liveHints(780, 30, DEFAULT_RULES, false).join()).toContain('Höchstgrenze von 12 Stunden überschritten');
    expect(liveHints(780, 30, DEFAULT_RULES, false, undefined, 0, 270).join()).not.toContain('Höchstgrenze');
  });
  it('is no work where the company does not count travel', () => {
    expect(month(trip(17, 'ride'), { ...DEFAULT_RULES, travelCountsAsWork: false })).toMatchObject({ workedMinutes: 540, travelMinutes: 270, rideMinutes: 270 });
  });
});
