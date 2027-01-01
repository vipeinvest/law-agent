import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { countAbsenceDays } from '@/domain/workday';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type AbsenceType, type TimeEntry } from '@/domain/types';

/** Vacation, sick leave and time off next to holidays, half days, part-time contracts and rosters. */
let seq = 0;
const away = (type: AbsenceType, dateFrom: string, dateTo = dateFrom, portion: Absence['portion'] = 1, status: Absence['status'] = 'approved'): Absence => ({ id: `a${++seq}`, userId: 'u1', dateFrom, dateTo, type, portion, note: null, status });
const work = (date: string, hours: number): TimeEntry => ({ id: `e${++seq}`, userId: 'u1', date, startAt: null, endAt: null, breakMinutes: 0, durationMinutes: hours * 60, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' });
const month = (m: number, absences: Absence[], entries: TimeEntry[] = [], opts: Partial<Parameters<typeof evaluatePeriod>[0]> = {}) =>
  evaluatePeriod({ userId: 'u1', year: 2026, month: m, rules: DEFAULT_RULES, employment: DEFAULT_EMPLOYMENT, entries, absences, balanceStartMinutes: 0, now: '2027-02-01T06:00:00Z', ...opts });
const day = (r: ReturnType<typeof month>, date: string) => r.days.find((d) => d.date === date)!;

describe('holidays inside an absence', () => {
  it('vacation 21.–31.12.2026 never costs the 25th', () => {
    const r = month(12, [away('vacation', '2026-12-21', '2026-12-31')]);
    const eves = ['2026-12-24', '2026-12-31'].reduce((s, d) => s + day(r, d).holidayFactor, 0);
    expect(r.absenceDays.vacation).toBe(8 - eves); // 21.–24. and 28.–31. are eight working days
    expect(day(r, '2026-12-25')).toMatchObject({ absenceType: undefined, creditMinutes: 480 });
    expect(day(r, '2026-12-24')).toMatchObject({ targetMinutes: 480, creditMinutes: 480 });
  });
  it('time off in lieu over 8.12. uses no hours of the account for the holiday', () => {
    const r = month(12, [away('time_comp', '2026-12-07', '2026-12-09')]);
    expect([r.absenceDays.time_comp, r.timeCompMinutes, day(r, '2026-12-08').creditMinutes]).toEqual([2, 960, 480]);
  });
});

describe('several absences on one day', () => {
  it('two halves are both counted', () => {
    const r = month(11, [away('vacation', '2026-11-04', '2026-11-04', 0.5), away('time_comp', '2026-11-04', '2026-11-04', 0.5)]);
    expect([r.absenceDays.vacation, r.absenceDays.time_comp, day(r, '2026-11-04').creditMinutes, r.timeCompMinutes]).toEqual([0.5, 0.5, 240, 240]);
    expect(day(r, '2026-11-04').absences).toEqual([{ type: 'time_comp', portion: 0.5 }, { type: 'vacation', portion: 0.5 }]);
  });
  it('a day is never counted more than once', () => {
    const r = month(11, [away('vacation', '2026-11-02', '2026-11-06'), away('training', '2026-11-04')]);
    expect([r.absenceDays.vacation, r.absenceDays.training, r.creditMinutes]).toEqual([5, 0, 2400]);
  });
  it('sick leave of more than three days interrupts vacation, shorter sick leave does not (UrlG § 5)', () => {
    const vacation = away('vacation', '2026-11-02', '2026-11-13');
    const long = month(11, [vacation, away('sick', '2026-11-04', '2026-11-10')]);
    expect([long.absenceDays.vacation, long.absenceDays.sick]).toEqual([5, 5]);
    const short = month(11, [vacation, away('sick', '2026-11-04', '2026-11-06')]);
    expect([short.absenceDays.vacation, short.absenceDays.sick]).toEqual([10, 0]);
  });
});

describe('target from the roster', () => {
  const employment = { ...DEFAULT_EMPLOYMENT, targetMode: 'plan' as const, weeklyMinutes: 1200 };
  it('vacation and sick days without a shift count with the hours of the contract', () => {
    const r = month(11, [away('vacation', '2026-11-09', '2026-11-20'), away('sick', '2026-11-23')], [], { employment, plannedMinutes: { '2026-11-03': 480 } });
    expect([r.absenceDays.vacation, r.absenceDays.sick]).toEqual([10, 1]);
    expect([r.targetMinutes, r.creditMinutes, r.balanceEndMinutes]).toEqual([480 + 11 * 240, 11 * 240, -480]);
  });
  it('a planned shift on the day decides about its hours', () => {
    const r = month(11, [away('sick', '2026-11-07')], [], { employment, plannedMinutes: { '2026-11-07': 480 } }); // Saturday
    expect([r.absenceDays.sick, r.targetMinutes, r.creditMinutes]).toEqual([1, 480, 480]);
  });
});

describe('extra hours of part-time staff', () => {
  const employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 1200 }; // 4 h a day
  const four = ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].map((d) => work(d, 6));
  it('are the same with a day off as with a day worked, and match the account', () => {
    for (const r of [month(11, [], [work('2026-11-02', 4), ...four], { employment }), month(11, [away('vacation', '2026-11-02')], four, { employment }), month(11, [away('sick', '2026-11-02')], four, { employment })]) expect(r.mehrarbeitMinutes).toBe(480);
    // time off in lieu is time that was moved: four of the hours stand for the free day
    expect(month(11, [away('time_comp', '2026-11-02')], four, { employment }).mehrarbeitMinutes).toBe(240);
  });
  it('count in a week with a holiday, in the month in which the week ends', () => {
    const r = month(11, [], ['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'].map((d) => work(d, 7)), { employment });
    expect(r.mehrarbeitMinutes).toBe(720);
  });
});

it('counting days alone gives the same numbers as the month', () => {
  const absences = [away('vacation', '2026-12-21', '2026-12-31'), away('vacation', '2026-12-04', '2026-12-04', 0.5), away('vacation', '2026-12-14', '2026-12-15', 1, 'requested')];
  const count = (includeRequested: boolean) => countAbsenceDays({ rules: DEFAULT_RULES, employment: DEFAULT_EMPLOYMENT, absences, from: '2026-12-01', to: '2026-12-31', includeRequested }).vacation;
  expect(count(false)).toBe(month(12, absences).absenceDays.vacation);
  expect(count(true)).toBe(count(false) + 2);
});

describe('illness reported in parts and next to other leave', () => {
  const vacation = away('vacation', '2026-11-02', '2026-11-13');
  it('parts without a gap are one illness', () => {
    const r = month(11, [vacation, away('sick', '2026-11-04', '2026-11-05'), away('sick', '2026-11-06', '2026-11-10')]);
    expect([r.absenceDays.vacation, r.absenceDays.sick]).toEqual([5, 5]);
  });
  it('two short illnesses with a gap are not', () => {
    const r = month(11, [vacation, away('sick', '2026-11-03', '2026-11-04'), away('sick', '2026-11-10', '2026-11-11')]);
    expect([r.absenceDays.vacation, r.absenceDays.sick]).toEqual([10, 0]);
  });
  it.each(['training', 'special_leave', 'care_leave', 'unpaid'] as const)('short sick leave counts during %s', (type) => {
    const r = month(11, [away(type, '2026-11-09', '2026-11-13'), away('sick', '2026-11-10', '2026-11-11')]);
    expect([r.absenceDays[type], r.absenceDays.sick]).toEqual([3, 2]);
  });
});

describe('a week away with a roster', () => {
  const plan = { ...DEFAULT_EMPLOYMENT, targetMode: 'plan' as const };
  const count = (a: Absence[], dates: string[]) => {
    const plannedMinutes = Object.fromEntries(dates.map((d) => [d, 480]));
    const days = countAbsenceDays({ rules: DEFAULT_RULES, employment: plan, absences: a, plannedMinutes, from: '2026-11-01', to: '2026-11-30' });
    const r = month(11, a, [], { employment: plan, plannedMinutes });
    expect(r.absenceDays).toEqual(days);
    return [days[a[0].type], r.targetMinutes];
  };
  const wedToSun = ['2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15'];
  it('costs the planned shifts and not the free days as well', () => {
    expect(count([away('vacation', '2026-11-09', '2026-11-15')], wedToSun)).toEqual([5, 2400]);
    expect(count([away('time_comp', '2026-11-09', '2026-11-15')], wedToSun)).toEqual([5, 2400]);
    expect(count([away('vacation', '2026-11-09')], wedToSun)).toEqual([0, 2400]);
  });
  it('takes the days of the contract where nothing was planned because of the absence', () => {
    expect(count([away('vacation', '2026-11-09', '2026-11-15')], [])).toEqual([5, 2400]);
    expect(count([away('vacation', '2026-11-09', '2026-11-11')], ['2026-11-12', '2026-11-13'])).toEqual([3, 2400]);
    expect(count([away('vacation', '2026-11-09', '2026-11-11')], ['2026-11-12', '2026-11-13', '2026-11-14'])).toEqual([2, 2400]);
  });
});
