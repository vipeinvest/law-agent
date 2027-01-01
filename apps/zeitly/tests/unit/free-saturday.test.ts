import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { addDays, localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';

const TZ = 'Europe/Vienna';
let seq = 0;
const work = (date: string, times: string): TimeEntry => {
  const [start, end] = times.split('-');
  return { id: `s${++seq}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, start, TZ), endAt: localDateTimeToInstant(date, end, TZ), breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' } as unknown as TimeEntry;
};
const found = (entries: TimeEntry[], month = 2, emp: Partial<Employment> = {}, rules: Partial<OrgRules> = {}) =>
  evaluatePeriod({ userId: 'u1', year: month > 9 ? 2026 : 2027, month, rules: { ...DEFAULT_RULES, weekendWork: true, freeSaturday: true, ...rules }, employment: { ...DEFAULT_EMPLOYMENT, ...emp }, entries, absences: [], balanceStartMinutes: 0, now: '2027-06-01T07:00:00Z' })
    .violations.filter((v) => v.code === 'FREE_SATURDAY').map((v) => `${v.date} ${v.severity}`);

describe('the free Saturday in shops', () => {
  it('follows a Saturday with work after 13:00', () => {
    const two = [work('2027-02-06', '12:00-18:00'), work('2027-02-13', '09:00-12:00')];
    expect(found(two)).toEqual(['2027-02-13 warn']);
    expect(found([work('2027-02-06', '09:00-13:00'), work('2027-02-13', '09:00-18:00')])).toEqual([]);
    expect(found([two[0], work('2027-02-20', '09:00-18:00')])).toEqual([]);
    // also over the end of a month
    expect(found([work('2027-01-30', '12:00-18:00'), work('2027-02-06', '12:00-18:00')])).toEqual(['2027-02-06 warn']);
  });
  it('only where the company has the rule, and not for people who agreed otherwise or work on Saturdays only', () => {
    const two = [work('2027-02-06', '12:00-18:00'), work('2027-02-13', '12:00-18:00')];
    expect(found(two, 2, {}, { freeSaturday: false })).toEqual([]);
    expect(found(two, 2, { everySaturday: true })).toEqual([]);
    expect(found(two, 2, { workDays: [6], weeklyMinutes: 480 })).toEqual([]);
  });
  it('leaves out the four Saturdays before Christmas', () => {
    const all = Array.from({ length: 6 }, (_, i) => work(addDays('2026-11-21', i * 7), '12:00-18:00'));
    // 28 November to 19 December
    expect(found(all, 12)).toEqual([]);
    expect(found(all.slice(0, 2), 11)).toEqual([]);
    // the Saturday before them still asks for the one after it
    expect(found([work('2026-11-14', '12:00-18:00'), ...all], 11)).toEqual(['2026-11-21 warn']);
  });
});
