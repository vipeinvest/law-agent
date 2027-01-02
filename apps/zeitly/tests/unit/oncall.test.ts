import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { addDays, localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type TimeEntry } from '@/domain/types';
import { workingYear } from '@/domain/vacation';

const TZ = 'Europe/Vienna';
const oncall = (date: string, start = '17:00', end = '22:00', nextDay = false, type: TimeEntry['type'] = 'oncall'): TimeEntry => ({
  id: `${date}-${start}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, start, TZ), endAt: localDateTimeToInstant(nextDay ? addDays(date, 1) : date, end, TZ),
  breakMinutes: 0, durationMinutes: null, type, location: 'office', projectId: null, note: null, source: 'manual', status: 'open',
});
const days = (from: string, n: number, skip: (d: string) => boolean = () => false) => {
  const out: string[] = [];
  for (let d = from; out.length < n; d = addDays(d, 1)) if (!skip(d)) out.push(d);
  return out;
};
const sunday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0;
const found = (entries: TimeEntry[], rules = {}, employment = {}, month = 11) =>
  evaluatePeriod({ userId: 'u1', year: 2026, month, rules: { ...DEFAULT_RULES, ...rules }, employment: { ...DEFAULT_EMPLOYMENT, ...employment }, entries, absences: [], balanceStartMinutes: 0, now: '2027-01-10T06:00:00.000Z' })
    .violations.filter((v) => v.code.startsWith('ONCALL')).map((v) => [v.date, v.severity, v.message, v.legalRef]);

describe('days on call', () => {
  it('ten in a month are fine, the eleventh is named', () => {
    const eleven = days('2026-11-02', 11, sunday).map((d) => oncall(d));
    expect(found(eleven.slice(0, 10))).toEqual([]);
    expect(found(eleven)).toEqual([['2026-11-13', 'warn', 'Rufbereitschaft an 11 Tagen im Monat, erlaubt sind 10.', 'AZG § 20a Abs 1']]);
    expect(found(eleven, {}, { azgExempt: true })).toEqual([]);
  });
  it('two on the same day count once, and work does not count', () => {
    const ten = days('2026-11-02', 10, sunday);
    expect(found([...ten.map((d) => oncall(d)), oncall(ten[0], '06:00', '07:00'), ...days('2026-11-16', 5).map((d) => oncall(d, '08:00', '12:00', false, 'work'))])).toEqual([]);
  });
  it('each month counts for itself', () => {
    const both = [...days('2026-10-20', 9, sunday), ...days('2026-11-02', 9, sunday)].map((d) => oncall(d));
    expect(found(both)).toEqual([]);
  });
  it('with the collective agreement thirty in three months are fine', () => {
    const rules = { oncallByQuarter: true };
    const weekdays = (from: string, n: number) => days(from, n, sunday).map((d) => oncall(d));
    const before = [...weekdays('2026-09-01', 10), ...weekdays('2026-10-01', 8)];
    expect(found([...before, ...weekdays('2026-11-02', 12)], rules)).toEqual([]);
    expect(found([...before, ...weekdays('2026-11-02', 13)], rules)).toEqual([['2026-11-16', 'warn', 'Rufbereitschaft an 31 Tagen in drei Monaten, erlaubt sind 30.', 'AZG § 20a Abs 1']]);
    // August is too long ago
    expect(found([...weekdays('2026-08-01', 20), ...before, ...weekdays('2026-11-02', 12)], rules)).toEqual([]);
    // told in the month in which it happens, not again in the one before
    expect(found([...before, ...weekdays('2026-11-02', 13)], rules, {}, 10)).toEqual([]);
  });
  it('rules kept from before the setting existed count by the month', () => {
    expect(found(days('2026-11-02', 11, sunday).map((d) => oncall(d)), { oncallByQuarter: undefined })).toHaveLength(1);
  });
});

describe('weekly rests on call', () => {
  it('two in a month are fine, the third is named', () => {
    const three = ['2026-11-01', '2026-11-15', '2026-11-22'].map((d) => oncall(d));
    expect(found(three.slice(1))).toEqual([]);
    expect(found(three)).toEqual([['2026-11-22', 'warn', 'Rufbereitschaft in 3 Wochenruhen des Monats, erlaubt sind 2.', 'ARG § 6a']]);
  });
  it('a night from Saturday to Sunday counts, one that ends at midnight does not', () => {
    const nights = ['2026-11-07', '2026-11-14', '2026-11-21'];
    expect(found(nights.map((d) => oncall(d, '20:00', '06:00', true)))).toHaveLength(1);
    expect(found(nights.map((d) => oncall(d, '18:00', '00:00', true)))).toEqual([]);
  });
});

describe('working year', () => {
  it('begins on the day somebody was hired', () => {
    expect(workingYear({ startDate: '2024-09-15' }, '2026-09-14')).toEqual({ from: '2025-09-15', to: '2026-09-14' });
    expect(workingYear({ startDate: '2024-09-15' }, '2026-09-15')).toEqual({ from: '2026-09-15', to: '2027-09-14' });
    expect(workingYear({}, '2026-05-01')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });
  it('that began on 29 February begins on 1 March in other years', () => {
    expect(workingYear({ startDate: '2024-02-29' }, '2026-03-01')).toEqual({ from: '2026-03-01', to: '2027-02-28' });
    expect(workingYear({ startDate: '2024-02-29' }, '2026-02-28')).toEqual({ from: '2025-03-01', to: '2026-02-28' });
    expect(workingYear({ startDate: '2024-02-29' }, '2028-02-29')).toEqual({ from: '2028-02-29', to: '2029-02-28' });
  });
});
