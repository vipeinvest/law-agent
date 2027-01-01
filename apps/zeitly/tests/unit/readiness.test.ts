import { describe, expect, it } from 'vitest';
import { beyondWeek, describeContract, sameContract } from '@/domain/contract';
import { evaluatePeriod, liveHints } from '@/domain/rules';
import { addDays, localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';

const TZ = 'Europe/Vienna';
/** A guard: twelve hours a day and 48 in the week are normal hours by the collective agreement (§ 5 AZG). */
const GUARD: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2880, workDays: [1, 2, 3, 4], readinessWeekMinutes: 2880 };
const duty = (date: string, start = '06:00', end = '18:30', breakMinutes = 30) =>
  ({ id: date, userId: 'u1', date, startAt: localDateTimeToInstant(date, start, TZ), endAt: localDateTimeToInstant(end <= start ? addDays(date, 1) : date, end, TZ), breakMinutes, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' }) as TimeEntry;
const month = (entries: TimeEntry[], employment: Partial<Employment> = {}, rules: Partial<OrgRules> = {}) =>
  evaluatePeriod({ userId: 'u1', year: 2026, month: 11, rules: { ...DEFAULT_RULES, normalWeeklyMinutes: 2310, overtimeThresholdWeeklyMinutes: 2310, fullTimeWeeklyMinutes: 2310, ...rules }, employment: { ...GUARD, ...employment }, entries, absences: [], balanceStartMinutes: 0, now: '2026-12-01T06:00:00.000Z' });
const days = (n: number, from = 9) => Array.from({ length: n }, (_, i) => duty(`2026-11-${String(from + i).padStart(2, '0')}`));

describe('work that is largely readiness', () => {
  it('has normal days of twelve hours and weeks as long as agreed', () => {
    expect(month(days(4)).overtimeMinutes).toBe(0);
    expect(month(days(4), { readinessWeekMinutes: undefined }).overtimeMinutes).toBeGreaterThan(900);
    expect(month(days(5)).overtimeMinutes).toBe(720);
    expect(month(days(5), { readinessWeekMinutes: 3600 }).overtimeMinutes).toBe(0);
    // at night as well
    expect(month([duty('2026-11-09', '18:00', '06:30'), duty('2026-11-10', '18:00', '06:30')]).overtimeMinutes).toBe(0);
  });
  it('beyond twelve hours it is overtime like everywhere, and a day beyond the limit', () => {
    const r = month([duty('2026-11-09', '06:00', '19:00')]);
    expect(r.overtimeMinutes).toBe(30);
    expect(r.days.find((d) => d.date === '2026-11-09')!.violations.map((v) => v.code)).toContain('DAILY_MAX_EXCEEDED');
  });
  it('the same while overtime is settled every month and the duties come from a roster', () => {
    const settle = { overtimeAccount: { from: '2026-01', rule: 'pay' } } as unknown as Partial<OrgRules>;
    expect(month(days(4), {}, settle).overtimeMinutes).toBe(0);
    expect(month(days(4), { targetMode: 'plan' }, settle).overtimeMinutes).toBe(0);
    expect(month(days(5), {}, settle).overtimeMinutes).toBe(720);
  });
  it('part-time: what goes beyond the contract is extra hours until overtime begins', () => {
    const r = month(days(5), { weeklyMinutes: 1440, workDays: [1, 2] });
    expect([r.mehrarbeitMinutes, r.overtimeMinutes]).toEqual([1440, 720]);
  });
  it('is part of the contract, so earlier months stay as they were', () => {
    const earlier = [{ until: '2026-11-15', weeklyMinutes: 2880, workDays: [1, 2, 3, 4], gleitzeit: false, allIn: false }];
    expect(month(days(4), { earlier }).overtimeMinutes).toBeGreaterThan(900);
    expect(month(days(4, 16), { earlier }).overtimeMinutes).toBe(0);
    expect(sameContract(GUARD, { ...GUARD, readinessWeekMinutes: undefined })).toBe(false);
    expect(describeContract(GUARD)).toBe('48:00 h, Mo–Do, Arbeitsbereitschaft bis 48:00 h');
  });
  it('a long contract is nothing to wonder about, and the running day gives no false alarm', () => {
    const rules = { ...DEFAULT_RULES, overtimeThresholdWeeklyMinutes: 2310 };
    expect([beyondWeek(GUARD, rules), beyondWeek({ ...GUARD, readinessWeekMinutes: undefined }, rules)]).toEqual([0, 570]);
    expect(month(days(1)).days.find((d) => d.date === '2026-11-09')!.agreedMinutes).toBe(720);
    expect(liveHints(660, 30, DEFAULT_RULES, false, undefined, 720)).toEqual([]);
  });
});
