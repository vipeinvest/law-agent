import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';
import { restoreSummary } from '@/lib/snapshot';
import { payable } from '@/lib/export/wages';
import { addDays, localDateTimeToInstant } from '@/domain/time';

const TZ = 'Europe/Vienna';
let seq = 0;
function shift(date: string, times: string, breakMinutes = 0): TimeEntry {
  const [start, end] = times.split('-');
  return { id: `s${++seq}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, start, TZ), endAt: localDateTimeToInstant(end <= start ? addDays(date, 1) : date, end, TZ), breakMinutes, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' };
}
const month = (entries: TimeEntry[], m = 11, employment: Partial<Employment> = {}, rules: Partial<OrgRules> = {}) => evaluatePeriod({ userId: 'u1', year: 2026, month: m, rules: { ...DEFAULT_RULES, ...rules }, employment: { ...DEFAULT_EMPLOYMENT, ...employment }, entries, absences: [], balanceStartMinutes: 0, now: '2027-02-01T06:00:00Z' });
const split = (...a: Parameters<typeof month>) => {
  const r = month(...a);
  return [r.overtime50Minutes, r.overtime100Minutes];
};
const week = (days: number[], times = '08:00-16:30') => days.map((d) => shift(`2026-11-${String(d).padStart(2, '0')}`, times, 30));

describe('overtime at 50 % and 100 %', () => {
  it('daytime overtime stays at 50 % when there is night work on another day', () => {
    expect(split([shift('2026-11-02', '08:00-18:30', 30), shift('2026-11-04', '18:00-02:30', 30), shift('2026-11-06', '08:00-16:30', 30)])).toEqual([120, 0]);
  });
  it('only the part of the overtime after 22:00 counts', () => {
    expect(split([shift('2026-11-03', '13:00-23:30', 30)])).toEqual([30, 90]);
  });
  it('a collective agreement may begin the 100 % earlier than the night work', () => {
    const late = [shift('2026-11-03', '11:00-22:30', 30)]; // three hours of overtime, from 19:30 on
    expect(split(late)).toEqual([150, 30]);
    const from20 = month(late, 11, {}, { overtimeNight: { start: '20:00', end: '06:00' } });
    expect([from20.overtime50Minutes, from20.overtime100Minutes, from20.nightMinutes]).toEqual([30, 150, 30]);
    const night = month(late, 11, {}, { nightStart: '21:00', nightEnd: '05:00' });
    expect([night.overtime50Minutes, night.overtime100Minutes, night.nightMinutes]).toEqual([90, 90, 90]);
    // the same beyond the week: the sixth day until 21:00
    expect(month([...week([2, 3, 4, 5, 6]), shift('2026-11-07', '17:00-21:00')], 11, {}, { overtimeNight: { start: '20:00', end: '06:00' } }).overtime100Minutes).toBe(60);
  });
  it('a collective agreement may know 100 % only at night, only on days of rest, or not at all', () => {
    // Saturday until 23:00 and Sunday until 12:00, both beyond the week
    const all = [...week([2, 3, 4, 5, 6]), shift('2026-11-07', '21:00-23:00'), shift('2026-11-08', '08:00-12:00')];
    const double = (rules: Partial<OrgRules>) => ((r) => [r.overtime50Minutes, r.overtime100Minutes])(month(all, 11, {}, rules));
    expect(double({})).toEqual([60, 300]);
    expect(double({ doubleOnRestDays: false })).toEqual([300, 60]);
    expect(double({ doubleAtNight: false })).toEqual([120, 240]);
    expect(double({ doubleAtNight: false, doubleOnRestDays: false })).toEqual([360, 0]);
    // the hours of the night themselves stay what they are
    expect(month(all, 11, {}, { doubleAtNight: false }).nightMinutes).toBe(60);
  });
  it('a break at night of which the time is known is no night work, on Sunday no Sunday work', () => {
    const night = { ...shift('2026-11-07', '21:00-05:30', 30), breaks: [{ start: localDateTimeToInstant('2026-11-08', '01:00', TZ), end: localDateTimeToInstant('2026-11-08', '01:30', TZ) }] };
    const r = month([night]);
    expect([r.workedMinutes, r.nightMinutes, r.sundayMinutes]).toEqual([480, 420, 300]);
    // eleven hours until 23:30: the last three began at 20:00, half an hour of them was a break
    const late = { ...shift('2026-11-03', '12:00-23:30', 30), breaks: [{ start: localDateTimeToInstant('2026-11-03', '22:00', TZ), end: localDateTimeToInstant('2026-11-03', '22:30', TZ) }] };
    expect(split([late])).toEqual([120, 60]);
    expect(split([shift('2026-11-03', '12:00-23:30', 30)])).toEqual([90, 90]);
    const unknown = month([shift('2026-11-07', '21:00-05:30', 30)]);
    expect([unknown.workedMinutes, unknown.nightMinutes, unknown.sundayMinutes]).toEqual([480, 450, 330]);
  });
  it('a night on Sunday counts once, and Monday morning is still night', () => {
    expect(split([shift('2026-11-08', '18:00-04:30', 30)])).toEqual([0, 120]);
    expect(split([shift('2026-11-08', '21:30-08:00', 30)])).toEqual([120, 0]); // the last two hours are 06:00–08:00 on Monday
  });
  it('the sixth day is overtime of the week: Saturday at 50 %, Sunday at 100 %', () => {
    expect(split([...week([2, 3, 4, 5, 6]), shift('2026-11-07', '08:00-12:00')])).toEqual([240, 0]);
    expect(split([...week([2, 3, 4, 5, 6]), shift('2026-11-08', '08:00-12:00')])).toEqual([0, 240]);
    expect(split([...week([2, 3, 4, 5, 6]), shift('2026-11-07', '08:00-12:00'), shift('2026-11-08', '08:00-18:00')])).toEqual([240, 600]);
  });
  it('overtime on a holiday is at 100 %', () => {
    expect(split([shift('2026-12-08', '08:00-16:45', 30)], 12)).toEqual([0, 15]);
  });
});

describe('the last week of somebody who leaves', () => {
  const days = [...[26, 27, 28, 29, 30].map((d) => shift(`2026-10-${d}`, '08:00-16:30', 30)), shift('2026-10-31', '08:00-14:00')];
  it('belongs to the month of the last day', () => {
    expect(month(days, 10, { endDate: '2026-10-31' }).overtimeMinutes).toBe(360);
    expect(month(days, 11, { endDate: '2026-10-31' }).overtimeMinutes).toBe(0);
  });
  it('for everybody else to the month in which the week ends', () => {
    expect([month(days, 10).overtimeMinutes, month(days, 11).overtimeMinutes]).toEqual([0, 360]);
  });
});

describe('hours between the week of the collective agreement and 40', () => {
  const retail = { normalWeeklyMinutes: 2310, differenceSurcharge: 'low' as const };
  const extra = (r: ReturnType<typeof month>) => [r.mehrarbeitMinutes, r.differenceMinutes ?? 0, r.overtimeMinutes];
  const full = { weeklyMinutes: 2310 };
  const half = { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5] };
  it('are told apart from overtime when it begins at 40', () => {
    const forty = week([2, 3, 4, 5, 6]);
    expect(extra(month(forty, 11, full, retail))).toEqual([90, 90, 0]);
    expect(extra(month([...forty, shift('2026-11-07', '08:00-10:00')], 11, full, retail))).toEqual([90, 90, 120]);
    // overtime from 38,5 hours on: there is nothing between
    expect(extra(month(forty, 11, full, { ...retail, overtimeThresholdWeeklyMinutes: 2310 }))).toEqual([0, 0, 90]);
    expect(extra(month(forty, 11))).toEqual([0, 0, 0]);
  });
  it('part-time work has as many in a week when their surcharge is small, first of all (§ 19d Abs 3c)', () => {
    const longer = week([2, 3, 4], '08:00-16:30'); // 24 hours
    expect(extra(month(longer, 11, half, retail))).toEqual([240, 90, 0]);
    expect(extra(month(week([2, 3], '08:00-16:30').concat(shift('2026-11-04', '08:00-13:00')), 11, half, retail))).toEqual([60, 60, 0]);
    expect(extra(month(week([2, 3, 4, 5, 6]), 11, half, retail))).toEqual([1200, 90, 0]);
  });
  it('with a higher surcharge they begin only beyond the full week', () => {
    const metal = { ...retail, differenceSurcharge: 'high' as const };
    expect(extra(month(week([2, 3, 4]), 11, half, metal))).toEqual([240, 0, 0]);
    expect(extra(month(week([2, 3, 4, 5, 6]), 11, half, metal))).toEqual([1200, 90, 0]);
    expect(extra(month(week([2, 3, 4, 5, 6]), 11, full, metal))).toEqual([90, 90, 0]);
  });
  it('hours that an all-in salary covers take nothing away from those of the other weeks', () => {
    // 20 hours a week; 25 are worked in two weeks, one of them after the change to all-in
    const five = (first: number) => week([first, first + 1, first + 2, first + 3, first + 4], '08:00-13:30');
    const contract = { workDays: [1, 2, 3, 4, 5], gleitzeit: false, weeklyMinutes: 1200 };
    const paid = (rules: object, allInFirst: boolean) => {
      const employment: Partial<Employment> = { ...contract, allIn: !allInFirst, earlier: [{ until: '2026-11-15', ...contract, allIn: allInFirst }] };
      const s = month([...five(2), ...five(16)], 11, employment, { ...retail, ...rules });
      const { mehrarbeit, difference } = payable(s, { ...DEFAULT_EMPLOYMENT, ...employment } as Employment);
      return [s.mehrarbeitMinutes, s.differenceMinutes, mehrarbeit, difference];
    };
    for (const first of [true, false]) {
      expect(paid({}, first)).toEqual([600, 180, 210, 90]);
      expect(paid({ overtimeAccount: { from: '2026-01', overtime: 'pay', extra: 'pay', surcharge: 'time', percent50: 50, percent100: 100 } }, first)).toEqual([600, 180, 210, 90]);
    }
  });
  it('all-in hours that are paid to this person all the same are split as well', () => {
    const employment: Partial<Employment> = { workDays: [1, 2, 3, 4, 5], gleitzeit: false, weeklyMinutes: 1200, allIn: true, overtimeRule: 'pay' };
    const s = month(week([2, 3, 4, 5, 6], '08:00-13:30'), 11, employment, { ...retail, overtimeAccount: { from: '2026-01', overtime: 'pay', extra: 'pay', surcharge: 'time', percent50: 50, percent100: 100 } });
    expect(payable(s, { ...DEFAULT_EMPLOYMENT, ...employment } as Employment)).toMatchObject({ mehrarbeit: 210, difference: 90 });
  });
  it('only a week that the settings page asks about has them', () => {
    const more = (rules: Partial<OrgRules>) => month(week([2, 3, 4]), 11, half, { ...retail, ...rules }).differenceMinutes;
    expect(more({})).toBe(90);
    for (const rules of [{ normalWeeklyMinutes: 1800 }, { overtimeThresholdWeeklyMinutes: 2700 }, { fullTimeWeeklyMinutes: 2310, overtimeThresholdWeeklyMinutes: 2310, normalWeeklyMinutes: 2280 }, { differenceSurcharge: null }]) expect(more(rules)).toBeUndefined();
  });
  it('a month approved before the setting stays as it was', () => {
    expect(extra(month(week([2, 3, 4]), 11, half, { ...retail, differenceSurcharge: undefined }))).toEqual([240, 0, 0]);
    // only its figures are on record: today's split has nothing to do with them
    const live = month(week([2, 3, 4]), 11, half, retail);
    expect(live.differenceMinutes).toBe(90);
    expect(restoreSummary({ mehrarbeitMinutes: 0 }, live, 0, 0).differenceMinutes).toBeUndefined();
  });
});
