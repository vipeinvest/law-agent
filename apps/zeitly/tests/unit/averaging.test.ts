import { describe, expect, it } from 'vitest';
import { averagingEnd } from '@/domain/averaging';
import { beyondWeek, describeContract, sameContract, weekKey } from '@/domain/contract';
import { evaluatePeriod } from '@/domain/rules';
import { addDays, localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';
import { averagingText } from '@/lib/format';

const TZ = 'Europe/Vienna';
const HOURS: Partial<OrgRules> = { normalWeeklyMinutes: 2340, overtimeThresholdWeeklyMinutes: 2340, fullTimeWeeklyMinutes: 2340 };
const SETTLED = { ...HOURS, overtimeAccount: { from: '2026-01', rule: 'pay' } } as unknown as Partial<OrgRules>;
/** A gardener: 39 hours on average, up to 45 in a week of the season. */
const GARDENER: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2340, workDays: [1, 2, 3, 4, 5], averagingWeekMinutes: 2700 };
const work = (date: string, hours: number) =>
  ({ id: date, userId: 'u1', date, startAt: localDateTimeToInstant(date, '07:00', TZ), endAt: new Date(Date.parse(localDateTimeToInstant(date, '07:00', TZ)) + (hours + 0.5) * 3600_000).toISOString(), breakMinutes: 30, durationMinutes: null, type: 'work', location: 'field' }) as unknown as TimeEntry;
const week = (hours: number[], monday = '2026-09-07') => hours.flatMap((h, i) => (h ? [work(addDays(monday, i), h)] : []));
const month = (entries: TimeEntry[], employment: Partial<Employment> = {}, rules: Partial<OrgRules> = HOURS, more: object = {}) =>
  evaluatePeriod({ userId: 'u1', year: 2026, month: 9, rules: { ...DEFAULT_RULES, ...rules }, employment: { ...GARDENER, ...employment }, entries, absences: [], balanceStartMinutes: 0, now: '2026-12-31T08:00:00Z', ...more } as unknown as Parameters<typeof evaluatePeriod>[0]);

describe('hours averaged over a longer time (§ 4 Abs 6 AZG)', () => {
  it('are normal hours up to the agreed week, and nine in a day', () => {
    expect(month(week([9, 9, 9, 9, 9])).overtimeMinutes).toBe(0);
    expect(month(week([9, 9, 9, 9, 9]), { averagingWeekMinutes: undefined }).overtimeMinutes).toBe(360);
    expect(month(week([10, 9, 9, 9, 8])).overtimeMinutes).toBe(60);
    expect(month(week([9, 9, 9, 9, 9, 3])).overtimeMinutes).toBe(180);
    expect(month(week([10, 10, 10, 10]), { workDays: [1, 2, 3, 4] }).overtimeMinutes).toBe(0);
  });
  it('stay in the time account hour by hour while overtime is paid out', () => {
    const at = (e: TimeEntry[], emp: Partial<Employment> = {}) => month(e, emp, SETTLED).balanceEndMinutes - month([], emp, SETTLED).balanceEndMinutes;
    expect(at(week([9, 9, 9, 9, 9]))).toBe(2700);
    expect(at(week([9, 9, 9, 9, 9]), { averagingWeekMinutes: undefined })).toBe(2340);
    expect(at(week([9, 9, 9, 9, 9, 3]))).toBe(2700); // the three hours on Saturday are paid
  });
  it('the same with the hours of a roster', () => {
    const planned = Object.fromEntries([0, 1, 2, 3, 4].map((i) => [addDays('2026-09-07', i), 540]));
    const r = month(week([9, 9, 9, 9, 9]), { targetMode: 'plan' }, SETTLED, { plannedMinutes: planned });
    expect([r.overtimeMinutes, r.mehrarbeitMinutes]).toEqual([0, 0]);
    expect(r.balanceEndMinutes).toBe(360);
  });
  it('the hours between the week of the collective agreement and 40 are no extra hours then', () => {
    const rules = { normalWeeklyMinutes: 2310, overtimeThresholdWeeklyMinutes: 2400, fullTimeWeeklyMinutes: 2400 };
    expect(month(week([8, 8, 8, 8, 8]), { weeklyMinutes: 2310, averagingWeekMinutes: undefined }, rules).mehrarbeitMinutes).toBe(90);
    expect(month(week([8, 8, 8, 8, 8]), { weeklyMinutes: 2310 }, rules).mehrarbeitMinutes).toBe(0);
    // part-time keeps its extra hours
    expect(month(week([8, 8, 8]), { weeklyMinutes: 1200, workDays: [1, 2, 3] }).mehrarbeitMinutes).toBe(240);
    expect(month(week([9, 9, 9, 9, 9]), { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5] }).mehrarbeitMinutes).toBe(1500);
  });
  it('do nothing beside flexitime, and belong to the contract of their time', () => {
    expect(month(week([9, 9, 9, 9, 9]), { gleitzeit: true }).overtimeMinutes).toBe(360);
    const earlier = [{ until: '2026-09-13', weeklyMinutes: 2340, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false }];
    expect(month(week([9, 9, 9, 9, 9]), { earlier }).overtimeMinutes).toBe(360);
    expect(month(week([9, 9, 9, 9, 9], '2026-09-14'), { earlier }).overtimeMinutes).toBe(0);
  });
  it('nobody who comes when needed has a week in the contract', () => {
    const called = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 0, targetMode: 'plan' as const };
    expect(describeContract(called)).toBe('nach Bedarf');
    expect(describeContract({ ...called, vacationDaysPerYear: 20 }, called)).toBe('nach Bedarf, 20 Urlaubstage');
    expect(describeContract({ ...called, targetMode: undefined })).toBe('0:00 h, Mo–Fr');
  });
  it('are named in the contract', () => {
    const plain = { ...GARDENER, averagingWeekMinutes: undefined };
    expect(describeContract(GARDENER)).toBe('39:00 h, Mo–Fr, Durchrechnung bis 45:00 h');
    expect([sameContract(GARDENER, plain), weekKey(GARDENER) === weekKey(plain)]).toEqual([false, false]);
    expect(beyondWeek({ ...GARDENER, weeklyMinutes: 2700 }, { ...DEFAULT_RULES, ...HOURS } as OrgRules)).toBe(0);
  });
});

describe('the end of the time they are averaged over', () => {
  const rules = { ...HOURS, averagingEndMonth: 9 };
  const found = (balance: number, employment: Partial<Employment> = {}, more: Partial<OrgRules> = rules, now = '2026-10-02T08:00:00Z') => {
    const run = (balanceStartMinutes: number) => month([], employment, more, { balanceStartMinutes, now });
    return run(balance - run(0).balanceEndMinutes).violations.filter((v) => v.code === 'FLEX_AVERAGE').map((v) => v.message);
  };
  it('says what is left, once the month is over', () => {
    expect(found(1500)).toEqual(['Ende der Durchrechnung: Guthaben 25:00 h. Was der Kollektivvertrag nicht weiter übertragen lässt, sind Überstunden.']);
    expect(found(-300)).toEqual(['Ende der Durchrechnung: 5:00 h zu wenig gearbeitet. Ob sie übertragen werden, sagt der Kollektivvertrag.']);
    expect(found(0)).toEqual([]);
    expect(found(1500, {}, rules, '2026-09-30T12:00:00Z')).toEqual([]);
  });
  it('only in that month, for these contracts, and when it is set', () => {
    expect(found(1500, {}, { ...rules, averagingEndMonth: 10 })).toEqual([]);
    expect(found(1500, { averagingWeekMinutes: undefined })).toEqual([]);
    expect(found(1500, { gleitzeit: true })).toEqual([]);
    expect(found(1500, {}, HOURS)).toEqual([]);
  });
  it('is told beforehand', () => {
    const all = { ...DEFAULT_RULES, averagingEndMonth: 2 };
    expect(averagingEnd(all, GARDENER, 2026, 9)).toBe('2027-02-28');
    expect(averagingEnd(all, GARDENER, 2027, 2)).toBe('2027-02-28');
    expect(averagingEnd(all, { ...GARDENER, endDate: '2026-11-30' }, 2026, 9)).toBeNull();
    expect(averagingEnd(DEFAULT_RULES, GARDENER, 2026, 9)).toBeNull();
    expect(averagingText('2027-02-28')).toBe('Durchrechnung bis 28.2.2027: Plus und Minus sollen sich bis dahin ausgleichen.');
  });
});
