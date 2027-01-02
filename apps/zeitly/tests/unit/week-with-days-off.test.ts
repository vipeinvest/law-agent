import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_OVERTIME } from '@/domain/settlement';
import { localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';

const TZ = 'Europe/Vienna';
/** Booked times as in '8-16': whole hours, without a break that would take something away. */
const work = (day: number, hours: string): TimeEntry => {
  const [from, to] = hours.split('-').map((h) => `${h.padStart(2, '0')}:00`);
  const date = `2026-12-${String(day).padStart(2, '0')}`;
  return { id: `${date}${from}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, from, TZ), endAt: localDateTimeToInstant(date, to, TZ), breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' };
};
const off = (day: number, type: Absence['type'], portion: 1 | 0.5 = 1, until = day): Absence => ({ id: `a${day}`, userId: 'u1', dateFrom: `2026-12-${String(day).padStart(2, '0')}`, dateTo: `2026-12-${String(until).padStart(2, '0')}`, type, portion, note: null, status: 'approved' });
const settle: OrgRules = { ...DEFAULT_RULES, overtimeAccount: { ...DEFAULT_OVERTIME, from: '2026-01' } };
/** December 2026 from the 7th to the 18th: 8 December, a Tuesday, is a public holiday; the week from the 14th has none. */
const week = (entries: TimeEntry[], absences: Absence[] = [], emp: Partial<Employment> = {}, rules: OrgRules = DEFAULT_RULES, no = '2026-W50') => {
  const r = evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: { ...rules, autoBreak: false } as OrgRules, employment: { ...DEFAULT_EMPLOYMENT, ...emp }, entries, absences, balanceStartMinutes: 0, now: '2027-01-02T06:00:00.000Z' });
  return r.weeks.find((w) => w.isoWeek === no)!.overtimeMinutes;
};

describe('overtime in a week with paid days off', () => {
  const usual = [14, 15, 16, 17, 18].map((d) => work(d, '8-16'));
  it('a Saturday on top is overtime with a public holiday in the week as well', () => {
    expect(week([...usual, work(19, '7-13')], [], {}, DEFAULT_RULES, '2026-W51')).toBe(360);
    expect(week([7, 9, 10, 11].map((d) => work(d, '8-16')).concat(work(12, '7-13')))).toBe(360);
  });
  it('and with vacation, sick leave or a course', () => {
    for (const type of ['vacation', 'sick', 'training'] as const) expect(week([...usual.slice(1), work(19, '7-13')], [off(14, type)], {}, DEFAULT_RULES, '2026-W51'), type).toBe(360);
    expect(week([work(14, '8-12'), ...usual.slice(1), work(19, '7-13')], [off(14, 'vacation', 0.5)], {}, DEFAULT_RULES, '2026-W51')).toBe(360);
  });
  it('time off in lieu is time that was moved, and unpaid leave is none', () => {
    for (const type of ['time_comp', 'unpaid'] as const) expect(week([...usual.slice(1), work(19, '7-13')], [off(14, type)], {}, DEFAULT_RULES, '2026-W51'), type).toBe(0);
  });
  it('whoever works on the holiday or the day off does not count it twice', () => {
    expect(week([7, 8, 9, 10, 11].map((d) => work(d, '8-16')))).toBe(0);
    expect(week([work(8, '8-12'), ...[7, 9, 10, 11].map((d) => work(d, '8-16'))])).toBe(0);
  });
  it('without work there is no overtime, also where the contract has more hours than the week', () => {
    expect(week([], [off(14, 'vacation', 1, 18)], { weeklyMinutes: 2700 }, DEFAULT_RULES, '2026-W51')).toBe(0);
  });
  it('flexitime counts the hours worked', () => {
    expect(week([7, 9, 10, 11].map((d) => work(d, '8-18')), [], { gleitzeit: true }, settle)).toBe(0);
  });
  it('by a roster: a day off with a shift counts as its shift, one without as what the contract has open', () => {
    const plan = (days: number[], booked: number[], type: Absence['type'] = 'vacation') =>
      evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: settle, employment: { ...DEFAULT_EMPLOYMENT, targetMode: 'plan', startDate: '2026-12-14', endDate: '2026-12-20' }, entries: booked.map((d) => ({ ...work(d, '8-16') })), absences: [off(14, type)], plannedMinutes: Object.fromEntries(days.map((d) => [`2026-12-${d}`, 480])), balanceStartMinutes: 0, now: '2027-01-02T06:00:00.000Z' });
    // four shifts, the day off takes the fifth; one more on Saturday is overtime
    expect(plan([15, 16, 17, 18], [15, 16, 17, 18]).overtimeMinutes).toBe(0);
    expect(plan([15, 16, 17, 18], [15, 16, 17, 18, 19])).toMatchObject({ overtimeMinutes: 480, balanceEndMinutes: 0 });
    // all hours of the contract have a shift on other days
    expect(plan([15, 16, 17, 18, 19], [15, 16, 17, 18, 19])).toMatchObject({ overtimeMinutes: 0, balanceEndMinutes: 0 });
    // the shift of the day off itself
    expect(plan([14, 15, 16, 17, 18], [15, 16, 17, 18, 19], 'sick')).toMatchObject({ overtimeMinutes: 480, balanceEndMinutes: 0 });
  });
  it('leaves no debt where the contract itself goes beyond the week', () => {
    const r = (absences: Absence[], days: number[]) =>
      evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: { ...settle, overtimeThresholdWeeklyMinutes: 2310 }, employment: { ...DEFAULT_EMPLOYMENT, startDate: '2026-12-14', endDate: '2026-12-20' }, entries: days.map((d) => work(d, '8-16')), absences, balanceStartMinutes: 0, now: '2027-01-02T06:00:00.000Z' });
    const [full, short] = [r([], [14, 15, 16, 17, 18]), r([off(14, 'vacation')], [15, 16, 17, 18])];
    expect(short.balanceEndMinutes).toBe(full.balanceEndMinutes);
    expect(short.overtimeMinutes).toBe(full.overtimeMinutes);
  });
  it('by a roster without a rule for overtime, the hours beyond the contract stay in the account', () => {
    const plan = (days: number[], booked: number[], absences: Absence[], now = '2027-01-02T06:00:00.000Z') =>
      evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: DEFAULT_RULES, employment: { ...DEFAULT_EMPLOYMENT, targetMode: 'plan', startDate: '2026-12-14', endDate: '2026-12-20' }, entries: booked.map((d) => work(d, '8-16')), absences, plannedMinutes: Object.fromEntries(days.map((d) => [`2026-12-${d}`, 480])), balanceStartMinutes: 0, now });
    const all = [14, 15, 16, 17, 18, 19];
    const [worked, off14] = [plan(all, all, []), plan(all, all.slice(1), [off(14, 'vacation')])];
    expect([worked.overtimeMinutes, worked.balanceEndMinutes]).toEqual([480, 480]);
    expect([off14.overtimeMinutes, off14.balanceEndMinutes]).toEqual([480, 480]);
  });
});

describe('a day of work that was moved within a part-time week', () => {
  /** Tuesday to Friday, 5 h a day. */
  const part = { weeklyMinutes: 1200, workDays: [2, 3, 4, 5] };
  const r = (entries: TimeEntry[], absences: Absence[]) => {
    const { mehrarbeitMinutes, balanceEndMinutes } = evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: DEFAULT_RULES, employment: { ...DEFAULT_EMPLOYMENT, ...part, startDate: '2026-12-14', endDate: '2026-12-20' }, entries, absences, balanceStartMinutes: 0, now: '2027-01-02T06:00:00.000Z' });
    return [mehrarbeitMinutes, balanceEndMinutes];
  };
  const days = (hours: string, ...of: number[]) => of.map((d) => work(d, hours));
  it('gives no extra hours with time off in lieu on the free day', () => {
    expect(r(days('8-13', 14, 15, 16, 17), [off(18, 'time_comp')])).toEqual([0, 0]);
  });
  it('only what goes beyond the free day is extra', () => {
    expect(r([...days('8-13', 15, 16, 17), work(14, '8-15')], [off(18, 'time_comp')])).toEqual([120, 120]);
    expect(r([...days('8-13', 14, 15, 16, 17), work(18, '8-10')], [off(18, 'time_comp', 0.5)])).toEqual([120, 120]);
  });
  it('by a roster as well', () => {
    const plan = (planned: number[], absences: Absence[]) => {
      const s = evaluatePeriod({ userId: 'u1', year: 2026, month: 12, rules: { ...settle, overtimeAccount: { ...settle.overtimeAccount!, extra: 'pay' } }, employment: { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 1200, targetMode: 'plan', startDate: '2026-12-14', endDate: '2026-12-20' }, entries: days('8-14', 15, 16, 17, 18), absences, plannedMinutes: Object.fromEntries(planned.map((d) => [`2026-12-${d}`, 360])), balanceStartMinutes: 0, now: '2027-01-02T06:00:00.000Z' });
      return [s.mehrarbeitMinutes, s.balanceEndMinutes];
    };
    // what is paid out is never taken from the account a second time
    expect(plan([15, 16, 17, 18], [])).toEqual([240, 0]);
    expect(plan([14, 15, 16, 17, 18], [off(14, 'time_comp')])).toEqual([240, 0]);
    expect(plan([15, 16, 17, 18], [off(14, 'time_comp')])).toEqual([0, 0]);
  });
  it('vacation on the day still counts as worked', () => {
    expect(r(days('8-13', 14, 15, 16, 17), [off(18, 'vacation')])).toEqual([300, 300]);
  });
});
