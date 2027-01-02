import { expect, it } from 'vitest';
import { evaluatePeriod, onlyHours } from '@/domain/rules';
import { dailyTargetMinutes } from '@/domain/workday';
import { localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type TimeEntry } from '@/domain/types';

/** A trainer, a lecturer: paid for the hours, without an employment. */
const entry = (date: string, start: string, end: string): TimeEntry => ({ id: `${date}${start}`, userId: 'u', date, startAt: localDateTimeToInstant(date, start, 'Europe/Vienna'), endAt: localDateTimeToInstant(date, end, 'Europe/Vienna'), breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' });
const month = (employment: Partial<Employment>, entries: TimeEntry[], more: Partial<Parameters<typeof evaluatePeriod>[0]> = {}) =>
  evaluatePeriod({ userId: 'u', year: 2026, month: 11, rules: { ...DEFAULT_RULES, overtimeRules: undefined } as typeof DEFAULT_RULES, employment: { ...DEFAULT_EMPLOYMENT, freelance: true, ...employment }, entries, absences: [], balanceStartMinutes: 0, now: '2026-12-01T06:00:00.000Z', ...more });
const evenings = ['2026-11-02', '2026-11-04', '2026-11-09', '2026-11-11'].map((d) => entry(d, '18:00', '20:00'));

it('the hours of a free contract are hours, and neither credit nor extra hours nor overtime', () => {
  for (const contract of [{ weeklyMinutes: 0 }, { weeklyMinutes: 180 }, { weeklyMinutes: 2400 }, { weeklyMinutes: 0, targetMode: 'plan' as const }]) {
    const s = month(contract, [...evenings, entry('2026-11-14', '08:00', '19:00')]);
    expect(s).toMatchObject({ workedMinutes: 1140, targetMinutes: 1140, mehrarbeitMinutes: 0, overtimeMinutes: 0, overtime50Minutes: 0, overtime100Minutes: 0, balanceEndMinutes: 0 });
    expect(s.settlement).toBeUndefined();
    expect(s.days.every((d) => d.targetMinutes === d.workedMinutes && d.overtimeMinutes === 0)).toBe(true);
  }
});
it('a balance from before stays as it is, and bookings change it', () => {
  const before = month({ weeklyMinutes: 180 }, evenings, { balanceStartMinutes: 90 });
  expect(before.balanceEndMinutes).toBe(90);
  // the pages leave the account away where there is none
  expect([onlyHours({ freelance: true }, month({}, evenings)), onlyHours({ freelance: true }, before), onlyHours({}, month({}, evenings))]).toEqual([true, false, false]);
});
it('no day is missing, and sick leave or a public holiday brings nothing', () => {
  expect(dailyTargetMinutes({ ...DEFAULT_EMPLOYMENT, freelance: true }, 1)).toBe(0);
  const s = month({ weeklyMinutes: 2400 }, [], { year: 2026, month: 12, now: '2027-01-02T06:00:00.000Z', absences: [{ id: 'a', userId: 'u', type: 'sick', dateFrom: '2026-12-01', dateTo: '2026-12-04', halfDay: false, status: 'approved' } as never] });
  expect(s).toMatchObject({ targetMinutes: 0, creditMinutes: 0, balanceEndMinutes: 0 });
});
it('nobody has to order more than ten hours, but long days and short nights are still pointed out', () => {
  expect(month({ weeklyMinutes: 0 }, [{ ...entry('2026-11-10', '08:00', '19:30'), breakMinutes: 30 }])).toMatchObject({ workedMinutes: 660, violations: [], warnCount: 0, errorCount: 0 });
  const s = month({ weeklyMinutes: 0 }, [entry('2026-11-10', '08:00', '22:00'), entry('2026-11-11', '05:00', '07:00')]);
  expect(s.violations.map((v) => v.code)).toEqual(expect.arrayContaining(['DAILY_MAX_EXCEEDED', 'REST_TOO_SHORT']));
});
