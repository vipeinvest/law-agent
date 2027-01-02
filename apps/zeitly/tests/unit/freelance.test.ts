import { expect, it } from 'vitest';
import { evaluatePeriod, liveHints, onlyHours } from '@/domain/rules';
import { changesSince, compactSummary } from '@/lib/snapshot';
import { wageValues } from '@/lib/export/wages';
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
  const s = month({ weeklyMinutes: 2400 }, [], { year: 2026, month: 12, now: '2027-01-02T06:00:00.000Z', absences: [{ id: 'a', userId: 'u', type: 'sick', dateFrom: '2026-12-01', dateTo: '2026-12-04', halfDay: false, status: 'approved' } as never] });
  expect(s).toMatchObject({ targetMinutes: 0, creditMinutes: 0, balanceEndMinutes: 0 });
});
it('nobody has to order more than ten hours, but long days and short nights are still pointed out', () => {
  expect(month({ weeklyMinutes: 0 }, [{ ...entry('2026-11-10', '08:00', '19:30'), breakMinutes: 30 }])).toMatchObject({ workedMinutes: 660, violations: [], warnCount: 0, errorCount: 0 });
  const s = month({ weeklyMinutes: 0 }, [entry('2026-11-10', '08:00', '22:00'), entry('2026-11-11', '05:00', '07:00')]);
  expect(s.violations.map((v) => v.code)).toEqual(expect.arrayContaining(['DAILY_MAX_EXCEEDED', 'REST_TOO_SHORT']));
});
it('agreed vacation counts, a public holiday and sick leave are not paid', () => {
  const absence = (type: string, from: string, to = from) => ({ id: from, userId: 'u', type, dateFrom: from, dateTo: to, portion: 1, status: 'approved' }) as never;
  const s = month({ weeklyMinutes: 1200 }, [], { year: 2026, month: 12, now: '2027-01-02T06:00:00.000Z', absences: [absence('vacation', '2026-12-14', '2026-12-18'), absence('sick', '2026-12-10')] });
  expect(s).toMatchObject({ holidayDays: 0, absenceDays: { vacation: 5, sick: 1 }, balanceEndMinutes: 0 });
  expect(wageValues(s, { ...DEFAULT_EMPLOYMENT, freelance: true })).toMatchObject({ vacation: 5, sick: 0, holiday: 0 });
  const roster = month({ weeklyMinutes: 1200, targetMode: 'plan' }, [], { year: 2026, month: 12, now: '2027-01-02T06:00:00.000Z', plannedMinutes: { '2026-12-08': 240, '2026-12-10': 240 }, absences: [absence('sick', '2026-12-10')] });
  expect(wageValues(roster, { ...DEFAULT_EMPLOYMENT, freelance: true })).toMatchObject({ sick: 0, holiday: 0 });
});
it('nothing speaks of credit or overtime, whatever else the contract says', () => {
  const long = ['01', '02', '03', '04'].map((d) => entry(`2026-12-${d}`, '05:00', '15:00'));
  for (const more of [{ gleitzeit: true }, { averagingWeekMinutes: 2700 }]) {
    const s = month({ weeklyMinutes: 300, ...more }, long, { year: 2026, month: 12, now: '2027-01-02T06:00:00.000Z', rules: { ...DEFAULT_RULES, flexCreditMinutes: 600, flexFrame: { start: '06:00', end: '20:00' } } as typeof DEFAULT_RULES });
    expect(s.violations.filter((v) => /Guthaben|Überstunden|Gleitzeit/.test(v.message))).toEqual([]);
  }
  expect(liveHints(510, 30, DEFAULT_RULES, false).join()).toContain('Überstunden');
  expect(liveHints(510, 30, DEFAULT_RULES, false, undefined, 0, 0, false, true)).toEqual([]);
});
it('a booking put right is no change of the contract', () => {
  const before = month({ weeklyMinutes: 0 }, evenings);
  const now = month({ weeklyMinutes: 0 }, [entry('2026-11-02', '18:00', '20:30'), ...evenings.slice(1)]);
  expect(changesSince({ ...compactSummary(before), records: 'a' }, now, 'b', true)).toEqual({ records: true, figures: false });
});
it('of all days away only agreed vacation goes to payroll', () => {
  const absence = (type: string, day: string) => ({ id: day, userId: 'u', type, dateFrom: day, dateTo: day, portion: 1, status: 'approved' }) as never;
  const s = month({ weeklyMinutes: 1200 }, [], { year: 2026, month: 12, now: '2027-01-02T06:00:00.000Z', absences: [absence('vacation', '2026-12-14'), absence('care', '2026-12-15'), absence('special', '2026-12-16'), absence('time_off', '2026-12-17'), absence('training', '2026-12-18'), absence('bad_weather', '2026-12-21')] });
  const paid = (vacationDaysPerYear: number) => Object.entries(wageValues(s, { ...DEFAULT_EMPLOYMENT, freelance: true, vacationDaysPerYear })).filter(([k, v]) => v && k in s.absenceDays);
  expect([paid(10), paid(0)]).toEqual([[['vacation', 1]], []]);
});
