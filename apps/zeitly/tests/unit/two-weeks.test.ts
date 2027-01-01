import { describe, expect, it } from 'vitest';
import { agreedOn, changeFrom, contractOn, contractsBetween, describeContract, sameWork, vacationFor, weekDaysOf } from '@/domain/contract';
import { evaluatePeriod } from '@/domain/rules';
import { addDays, eachDay, isoWeekday, localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type TimeEntry } from '@/domain/types';
import { beginTurn, isFirst, readTurn, startWith, turnTexts } from '@/domain/two-weeks';
import { countAbsenceDays } from '@/domain/workday';

/** Every other Friday off, as on building sites: a week of 42 hours and one of 36, 39 on average. */
const LONG = { 1: 510, 2: 510, 3: 510, 4: 510, 5: 480 };
const SHORT = { 1: 540, 2: 540, 3: 540, 4: 540 };
const emp: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2340, workDays: [1, 2, 3, 4, 5], weeks: { since: '2026-11-30', first: LONG, second: SHORT } };
const rules = { ...DEFAULT_RULES, overtimeThresholdWeeklyMinutes: 2340, fullTimeWeeklyMinutes: 2340, normalWeeklyMinutes: 2340 };
let seq = 0;
const work = (date: string, minutes: number): TimeEntry => {
  const startAt = localDateTimeToInstant(date, '07:00', 'Europe/Vienna');
  return { id: `w${++seq}`, userId: 'u1', date, startAt, endAt: new Date(new Date(startAt).getTime() + (minutes + 30) * 60_000).toISOString(), breakMinutes: 30, durationMinutes: null, type: 'work', location: 'field', projectId: null, note: null, source: 'manual', status: 'submitted' };
};
const month = (entries: TimeEntry[], e = emp, m = 11, more = {}) =>
  evaluatePeriod({ userId: 'u1', year: 2026, month: m, rules: { ...rules, ...more }, employment: { ...e, trackingStart: '2026-10-05' }, entries, absences: [], balanceStartMinutes: 0, now: '2027-01-20T08:00:00Z' });
const usual = (from: string, to: string) => [...eachDay(from, to)].filter((d) => d !== '2026-10-26' && d !== '2026-12-08').flatMap((d) => ((m) => (m ? [work(d, m)] : []))(contractOn(emp, d).dailyPattern?.[isoWeekday(d)] ?? 0));

describe('two weeks in turn', () => {
  it('the contract of a day is that of its week, before and after the first one', () => {
    const fridays = ['2026-11-20', '2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18', '2027-01-01'];
    expect(fridays.map((d) => contractOn(emp, d).workDays.includes(5))).toEqual([true, false, true, false, true, true]);
    expect(contractOn(emp, '2026-12-13')).toMatchObject({ weeklyMinutes: 2160, workDays: [1, 2, 3, 4], dailyPattern: SHORT });
    expect(contractOn(emp, '2026-12-14')).toMatchObject({ weeklyMinutes: 2520, workDays: [1, 2, 3, 4, 5], dailyPattern: LONG });
    // what was agreed is one contract all the time
    expect(agreedOn(emp, '2026-12-13').weeklyMinutes).toBe(2340);
    expect(contractsBetween(emp, '2026-12-01', '2026-12-31').map((c) => c.contract.weeklyMinutes)).toEqual([2340]);
    expect(describeContract(emp)).toBe('39:00 h im Schnitt, abwechselnd Mo–Do 8:30, Fr 8:00 und Mo–Do 9:00');
  });
  it('a month as agreed has neither overtime nor extra hours nor a balance', () => {
    const r = month(usual('2026-10-26', '2026-12-06'));
    expect([r.targetMinutes, r.overtimeMinutes, r.mehrarbeitMinutes, r.balanceEndMinutes]).toEqual([2520 + 2160 + 2520 + 2160 + 510, 0, 0, 0]);
    expect(r.days.filter((d) => d.weekday === 5).map((d) => d.targetMinutes)).toEqual([480, 0, 480, 0]);
  });
  it('work on the free Friday is overtime, and a long week is not', () => {
    const r = month([...usual('2026-10-26', '2026-12-06'), work('2026-11-13', 300)]);
    expect([r.overtimeMinutes, r.mehrarbeitMinutes, r.balanceEndMinutes]).toEqual([300, 0, 300]);
    // where overtime begins after 40 hours, the hour up to there is an extra hour in either week
    const s = month([...usual('2026-10-26', '2026-12-06'), work('2026-11-13', 300)], emp, 11, { overtimeThresholdWeeklyMinutes: 2400, fullTimeWeeklyMinutes: 2400 });
    expect([s.overtimeMinutes, s.mehrarbeitMinutes]).toEqual([240, 60]);
  });
  it('a fortnight of vacation takes nine days', () => {
    const count = (from: string, to: string) => countAbsenceDays({ rules, employment: emp, from, to, absences: [{ id: 'a', userId: 'u1', dateFrom: from, dateTo: to, type: 'vacation', status: 'approved', halfDay: false } as never] }).vacation;
    expect([count('2026-11-09', '2026-11-22'), count('2026-11-09', '2026-11-15'), count('2026-11-16', '2026-11-22')]).toEqual([9, 4, 5]);
    expect([weekDaysOf(emp), vacationFor(25, 5, weekDaysOf(emp))]).toEqual([4.5, 22.5]);
  });
  it('begins with a change of contract and leaves the time before alone', () => {
    const before: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2340, workDays: [1, 2, 3, 4, 5] };
    const next = changeFrom(before, { ...before, weeks: emp.weeks }, '2026-11-30');
    expect([contractOn(next, '2026-11-27').weeks, contractOn(next, '2026-11-27').dailyPattern, contractOn(next, '2026-12-11').workDays.length]).toEqual([undefined, undefined, 4]);
    const back = changeFrom(next, { ...before, earlier: next.earlier }, '2027-01-04');
    expect([contractOn(back, '2026-12-11').workDays.length, contractOn(back, '2027-01-08').workDays.length]).toEqual([4, 5]);
    // the same weeks the other way round are another contract, the same from a later Monday on is none
    const since = (d: string) => ({ ...emp, weeks: { ...emp.weeks!, since: d } });
    expect([sameWork(emp, since('2026-12-07')), sameWork(emp, since(addDays('2026-11-30', 28))), sameWork(emp, before)]).toEqual([false, true, false]);
  });
  it('is typed as two rows of hours, free days stay empty', () => {
    // full time begins with long days and a shorter Friday every other week, as most building sites have it
    const t = beginTurn([1, 2, 3, 4, 5], 2340, '2027-01-01');
    expect([t.first, t.second, isFirst(t, '2027-01-01')]).toEqual([{ 1: '9', 2: '9', 3: '9', 4: '9', 5: '6' }, { 1: '9', 2: '9', 3: '9', 4: '9' }, true]);
    expect(readTurn(t)).toMatchObject({ weeklyMinutes: 2340, workDays: [1, 2, 3, 4, 5], first: 2520, second: 2160, wrong: null });
    // part-time: the same days, the last of them every other week
    expect(readTurn(beginTurn([1, 2, 3], 1500, '2027-01-01'))).toMatchObject({ weeklyMinutes: 1500, workDays: [1, 2, 3], wrong: null });
    expect(readTurn({ ...t, second: {} })).toMatchObject({ weeks: null, wrong: 'second', day: null });
    expect(readTurn({ ...t, second: { 1: 'x' } })).toMatchObject({ weeks: null, wrong: 'second', day: 1 });
    expect(readTurn({ ...t, first: { 5: '13' } })).toMatchObject({ weeks: null, wrong: 'first', day: 5 });
  });
  it('what was typed is stored the same way whenever somebody looks at it', () => {
    const stored = readTurn(turnTexts(emp.weeks!)).weeks!;
    expect(sameWork(emp, { ...emp, weeks: stored })).toBe(true);
    const now = turnTexts(stored);
    expect(readTurn(now).weeks).toEqual(stored);
    expect(['2027-01-01', '2027-01-04', '2027-01-11'].map((d) => isFirst(now, d))).toEqual([true, false, true]);
    for (const day of ['2027-01-01', '2027-01-20', '2027-03-01']) expect(readTurn(startWith(now, day, isFirst(now, day))).weeks).toEqual(stored);
    // the other way round
    const other = startWith(now, '2027-01-01', false);
    expect([isFirst(other, '2027-01-01'), isFirst(other, '2027-01-04'), sameWork(emp, { ...emp, weeks: readTurn(other).weeks! })]).toEqual([false, true, false]);
  });
});
