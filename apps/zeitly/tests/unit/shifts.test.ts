import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type TimeEntry } from '@/domain/types';
import { addDays, localDateTimeToInstant } from '@/domain/time';

/** Shifts over midnight, split shifts, on-call time and the 17-week average. */
const TZ = 'Europe/Vienna';
let seq = 0;
/** "22:00-06:30" on a day; an end before the start is on the next day. */
function shift(date: string, times: string, breakMinutes = 0, extra: Partial<TimeEntry> = {}): TimeEntry {
  const [start, end] = times.split('-');
  return { id: `s${++seq}`, userId: 'u1', date, startAt: localDateTimeToInstant(date, start, TZ), endAt: localDateTimeToInstant(end <= start ? addDays(date, 1) : date, end, TZ), breakMinutes, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open', ...extra };
}
/** As clocks were stored before: cut at midnight, the second part on the next day. */
const cut = (date: string, start: string, end: string, breakMinutes = 0) => [shift(date, `${start}-00:00`, breakMinutes), shift(addDays(date, 1), `00:00-${end}`)];
const month = (entries: TimeEntry[], m = 11, opts: Partial<Parameters<typeof evaluatePeriod>[0]> = {}) => evaluatePeriod({ userId: 'u1', year: 2026, month: m, rules: DEFAULT_RULES, employment: DEFAULT_EMPLOYMENT, entries, absences: [], balanceStartMinutes: 0, now: '2027-02-01T06:00:00Z', ...opts });
const problems = (r: ReturnType<typeof month>) => r.violations.filter((x) => x.severity !== 'info').map((x) => `${x.date} ${x.code}`);
const day = (r: ReturnType<typeof month>, date: string) => r.days.find((d) => d.date === date)!;

describe('shifts over midnight', () => {
  it('22:00–06:30 with half an hour of break is fine, as one booking or cut at midnight', () => {
    for (const entries of [[shift('2026-11-03', '22:00-06:30', 30)], cut('2026-11-03', '22:00', '06:30', 30), [shift('2026-11-03', '22:00-02:00'), shift('2026-11-04', '02:30-06:30')]]) {
      const r = month(entries);
      expect(problems(r)).toEqual([]);
      expect([r.workedMinutes, r.overtimeMinutes]).toEqual([480, 0]);
    }
  });
  it('limits count for the whole shift, on the day it began', () => {
    const one = month([shift('2026-11-03', '14:00-04:00', 60)]);
    const two = month(cut('2026-11-03', '14:00', '04:00', 60));
    for (const r of [one, two]) {
      expect(problems(r)).toEqual(['2026-11-03 DAILY_MAX_EXCEEDED']);
      expect(r.overtimeMinutes).toBe(300);
    }
    expect(problems(month(cut('2026-11-03', '20:00', '04:00')))).toEqual(['2026-11-03 BREAK_MISSING']);
  });
  it('two nights in a row keep their rest; a short one is still reported', () => {
    expect(problems(month([...cut('2026-11-03', '22:00', '06:00', 30), ...cut('2026-11-04', '22:00', '06:00', 30)]))).toEqual([]);
    expect(problems(month([shift('2026-11-03', '22:00-06:00', 30), shift('2026-11-04', '14:00-22:00', 30)]))).toEqual(['2026-11-04 REST_TOO_SHORT']);
    expect(problems(month([shift('2026-11-03', '15:00-23:00', 30), shift('2026-11-04', '02:00-06:00')]))).toEqual(['2026-11-04 REST_TOO_SHORT']);
  });
  it('two shifts that begin on the same day are judged one by one', () => {
    const r = month([shift('2026-11-03', '00:00-06:00'), shift('2026-11-03', '22:00-06:00', 30)]);
    expect(problems(r)).toEqual([]);
    expect([r.workedMinutes, r.overtimeMinutes]).toEqual([810, 0]);
  });
  it('an agreed break is deducted once for a shift that was cut at midnight', () => {
    const rules = { ...DEFAULT_RULES, autoBreakDeduction: true, fixedBreakAgreement: true };
    expect(month(cut('2026-11-03', '22:00', '06:00'), 11, { rules }).workedMinutes).toBe(450);
    expect(month([shift('2026-11-03', '22:00-06:00')], 11, { rules }).workedMinutes).toBe(450);
  });
  it('also when the part before midnight is shorter than the break', () => {
    const rules = { ...DEFAULT_RULES, autoBreakDeduction: true, fixedBreakAgreement: true };
    const r = month(cut('2026-11-03', '23:50', '07:00'), 11, { rules });
    expect(r.workedMinutes).toBe(400);
    expect(['2026-11-03', '2026-11-04'].map((d) => [day(r, d).autoBreakMinutes, day(r, d).workedMinutes])).toEqual([[10, 0], [20, 400]]);
  });
  it('bookings that overlap past midnight are found', () => {
    expect(problems(month([shift('2026-11-03', '22:00-06:00', 30), shift('2026-11-04', '05:00-08:00')]))).toContain('2026-11-04 ENTRY_OVERLAP');
    // the long one covers both others
    expect(month([shift('2026-11-03', '08:00-16:00', 30), shift('2026-11-03', '09:00-10:00'), shift('2026-11-03', '14:00-15:00')]).violations.filter((x) => x.code === 'ENTRY_OVERLAP')).toHaveLength(2);
  });
  it('both nights of the clock change count the hours that passed', () => {
    // 29.3.2026 02:00 → 03:00, 25.10.2026 03:00 → 02:00
    const spring = month([shift('2026-03-28', '22:00-06:00', 30)], 3);
    const autumn = month([shift('2026-10-24', '22:00-06:00', 30)], 10);
    expect([spring.workedMinutes, spring.nightMinutes, autumn.workedMinutes, autumn.nightMinutes]).toEqual([390, 390, 510, 510]);
    expect([...problems(spring), ...problems(autumn)]).toEqual([]);
  });
});

describe('night, Sunday and holiday hours follow the clock', () => {
  it('Saturday 31.10. to Sunday 1.11. (Allerheiligen): 6 of 8 hours', () => {
    const r = month([shift('2026-10-31', '22:00-06:00', 30)], 10);
    expect([r.workedMinutes, r.sundayMinutes, r.holidayMinutes, r.nightMinutes]).toEqual([450, 360, 360, 450]);
    expect(r.violations.map((x) => x.code)).toEqual(expect.arrayContaining(['SUNDAY_WORK', 'HOLIDAY_WORK']));
  });
  it('Sunday 8.11. to Monday: 2 of 8 hours', () => {
    const r = month([shift('2026-11-08', '22:00-06:00', 30)]);
    expect([r.sundayMinutes, r.holidayMinutes, r.nightMinutes]).toEqual([120, 0, 450]);
  });
  it('a booking with a duration only counts for its day', () => {
    const r = month([{ ...shift('2026-11-08', '08:00-12:00'), startAt: null, endAt: null, durationMinutes: 240 }]);
    expect(r.sundayMinutes).toBe(240);
  });
});

describe('split shifts and on-call time', () => {
  it('five hours between two parts of a day are a break', () => {
    const r = month([shift('2026-11-03', '08:00-12:00'), shift('2026-11-03', '17:00-21:00')]);
    expect(problems(r)).toEqual([]);
    expect(day(r, '2026-11-03').breakMinutes).toBe(0); // free time, not shown as a break
  });
  it('on-call time does not interrupt the daily rest', () => {
    const r = month([shift('2026-11-03', '08:00-16:30', 30), shift('2026-11-03', '17:00-07:00', 0, { type: 'oncall' }), shift('2026-11-04', '08:00-16:30', 30)]);
    expect(problems(r)).toEqual([]);
    expect(r.oncallMinutes).toBe(840);
  });
  it('a call-out may interrupt the rest when one part of it has eight hours', () => {
    const rest = (called: string[], next = '08:00-16:30', duty: Partial<TimeEntry> | null = { type: 'oncall' }) => {
      const nights = called.map((x) => (x < '12' ? shift('2026-11-04', x) : shift('2026-11-03', x)));
      const r = month([shift('2026-11-03', '08:00-16:30', 30), shift('2026-11-03', '17:00-08:00', 0, duty ?? {}), ...nights, shift('2026-11-04', next, 30)].filter((e) => duty || e.startAt !== localDateTimeToInstant('2026-11-03', '17:00', TZ)));
      return r.violations.filter((x) => x.code === 'REST_TOO_SHORT').map((x) => `${x.date} ${x.severity} ${x.legalRef}`);
    };
    expect(rest(['22:00-23:00'])).toEqual(['2026-11-04 warn AZG § 20a Abs 2']); // nine hours after it
    expect(rest(['02:00-04:00'])).toEqual(['2026-11-04 warn AZG § 20a Abs 2']); // nine and a half before it
    expect(rest(['23:00-00:30'])).toEqual(['2026-11-04 error AZG § 12 Abs 1']); // neither
    expect(rest(['22:00-23:00', '03:00-04:00'])).toEqual(['2026-11-04 error AZG § 12 Abs 1']);
    expect(rest(['18:00-19:00'])).toEqual([]); // still eleven hours in one piece
    expect(rest(['22:00-23:00'], '08:00-16:30', null)).toEqual(['2026-11-04 error AZG § 12 Abs 1']); // not on call
  });
  it('a call-out is one too when on-call time is booked in parts, day after day, or ends during it', () => {
    const rest = (night: Array<[string, string, boolean?]>) => {
      const r = month([shift('2026-11-03', '08:00-16:30', 30), ...night.map(([d, x, duty]) => shift(d, x, 0, duty ? { type: 'oncall' } : {})), shift('2026-11-04', '08:00-16:30', 30)]);
      return r.violations.filter((x) => x.code === 'REST_TOO_SHORT').map((x) => `${x.date} ${x.severity}`);
    };
    expect(rest([['2026-11-03', '17:00-22:00', true], ['2026-11-03', '22:00-23:00'], ['2026-11-03', '23:00-08:00', true]])).toEqual(['2026-11-04 warn']);
    expect(rest([['2026-11-03', '16:30-23:00', true], ['2026-11-03', '22:15-23:15']])).toEqual(['2026-11-04 warn']);
    expect(rest([['2026-11-03', '00:00-00:00', true], ['2026-11-04', '00:00-00:00', true], ['2026-11-03', '22:00-23:00']])).not.toContain('2026-11-04 error');
    // between two duties, but no call-out: the shift itself
    expect(rest([['2026-11-02', '16:30-08:00', true], ['2026-11-03', '16:30-08:00', true], ['2026-11-03', '22:00-23:00']])).toEqual(['2026-11-04 warn']);
  });
  it('the regular day that begins before the on-call time is over is no call-out', () => {
    const rest = (called: string[]) => month([shift('2026-11-03', '13:00-21:00', 30), shift('2026-11-03', '21:00-08:00', 0, { type: 'oncall' }), ...called.map((x) => shift('2026-11-03', x)), shift('2026-11-04', '07:30-16:00', 30)]).violations.filter((x) => x.code === 'REST_TOO_SHORT').map((x) => `${x.date} ${x.severity}`);
    expect(rest([])).toEqual(['2026-11-04 error']);
    expect(rest(['23:00-00:30'])).toEqual(['2026-11-04 error']);
  });
  it('a planned shift during on-call time is no call-out', () => {
    const list = [shift('2026-11-06', '14:00-22:00', 30), shift('2026-11-07', '08:00-08:00', 0, { type: 'oncall' }), shift('2026-11-07', '08:00-14:00')];
    const of = (planned?: Record<string, number>) => month(list, 11, { plannedMinutes: planned }).violations.filter((x) => x.code === 'REST_TOO_SHORT').map((x) => x.severity);
    expect(of({ '2026-11-07': 360 })).toEqual(['error']);
    expect(of()).toEqual(['warn']); // nobody can tell
  });
  it('a short weekend is seen when Sunday is the last day of the month', () => {
    const r = month([shift('2026-05-30', '12:00-20:00', 30), shift('2026-06-01', '06:00-14:00', 30)], 5);
    expect(problems(r)).toEqual(['2026-05-31 WEEKEND_REST_SHORT']);
  });
});

describe('average over 17 weeks', () => {
  /** Monday to Friday, the same hours each day, for whole weeks */
  const weeks = (monday: string, n: number, hours: number, skip: number[] = []) =>
    Array.from({ length: n }, (_, w) => w).filter((w) => !skip.includes(w)).flatMap((w) => [0, 1, 2, 3, 4].map((d) => ({ ...shift(addDays(monday, w * 7 + d), '07:00-08:00'), startAt: null, endAt: null, durationMinutes: hours * 12 })));
  const avg = (entries: TimeEntry[], opts = {}) => month(entries, 11, opts).violations.filter((x) => x.code === 'AVG_17W_EXCEEDED').map((x) => [x.date, x.message.match(/[\d:]+ h/)![0]]);

  it('three long weeks after 14 normal ones are no problem; 17 long ones are', () => {
    expect(avg([...weeks('2026-06-01', 21, 40), ...weeks('2026-10-26', 3, 52.5)])).toEqual([]);
    expect(avg(weeks('2026-06-01', 23, 50))).toEqual([['2026-11-01', '50:00 h'], ['2026-11-08', '50:00 h']]);
  });
  it('without 17 weeks on record there is no average', () => {
    expect(avg(weeks('2026-10-05', 8, 55))).toEqual([]);
  });
  it('vacation and sick leave change neither the hours nor the average', () => {
    const vacation: Absence = { id: 'a1', userId: 'u1', dateFrom: '2026-10-12', dateTo: '2026-10-25', type: 'vacation', portion: 1, note: null, status: 'approved' };
    const entries = weeks('2026-06-01', 23, 50, [19, 20]);
    expect(avg(entries, { absences: [vacation] })).toEqual([['2026-11-01', '50:00 h'], ['2026-11-08', '50:00 h']]);
    expect(avg(entries)).toEqual([]);
  });
});

describe('weekly rest where weekend work is allowed (ARG § 4)', () => {
  const rules = { ...DEFAULT_RULES, weekendWork: true };
  const days = (list: string[], times = '10:00-18:00') => list.map((d) => shift(`2026-11-${d}`, times, 30));
  const rest = (entries: TimeEntry[]) => problems(month(entries, 11, { rules })).filter((x) => x.includes('REST'));

  it('may lie on any days of the week, with one whole day off', () => {
    // Monday the 9th and Tuesday off, work until Sunday
    const week = days(['11', '12', '13', '14', '15']);
    expect(rest(week)).toEqual([]);
    expect(problems(month(week))).toContain('2026-11-15 WEEKEND_REST_SHORT');
  });
  it('is missing with seven days of work, and when no whole day is free', () => {
    const all = ['09', '10', '11', '12', '13', '14', '15', '16'];
    expect(rest([...days(['08']), ...days(all)])).toEqual(['2026-11-15 WEEKEND_REST_SHORT']);
    // Wednesday off, but only from 22:00 to 08:00 on Thursday: 34 hours
    expect(rest([...days(['08', '09', '10']), shift('2026-11-10', '19:00-22:00'), shift('2026-11-12', '08:00-14:00'), ...days(['13', '14', '15', '16'])])).toEqual(['2026-11-15 WEEKEND_REST_SHORT']);
  });
  it('needs a day without work also where only hours are recorded', () => {
    const hours = (list: string[]) => list.map((d) => ({ ...shift(`2026-11-${d}`, '08:00-16:00'), startAt: null, endAt: null, durationMinutes: 480 }));
    expect(rest(hours(['09', '10', '11', '12', '13', '14', '15']))).toEqual(['2026-11-15 WEEKEND_REST_SHORT']);
    expect(rest(hours(['09', '10', '11', '12', '13', '14']))).toEqual([]);
  });
  it('across Sunday night counts for one of the two weeks', () => {
    // off from Saturday evening to Tuesday morning, then work to the end of the next week
    const before = days(['02', '03', '04', '05', '06', '07']);
    const after = days(['10', '11', '12', '13', '14', '15', '16']);
    expect(rest([...before, ...after])).toEqual(['2026-11-15 WEEKEND_REST_SHORT']);
    // with a day off in the first week as well there is one for each
    expect(rest([...before.filter((e) => e.date !== '2026-11-04'), ...after])).toEqual([]);
    // two rests for three weeks are one too few
    const daily = Array.from({ length: 43 }, (_, i) => addDays('2026-10-19', i)).filter((d) => !['2026-10-21', '2026-10-28', '2026-11-08', '2026-11-09', '2026-11-15', '2026-11-16', '2026-11-25'].includes(d));
    expect(rest(daily.map((d) => shift(d, '10:00-18:00', 30)))).toEqual(['2026-11-22 WEEKEND_REST_SHORT']);
    // and a rest of 72 hours is enough for both
    expect(rest([...before.filter((e) => e.date !== '2026-11-07'), ...after])).toEqual([]);
  });
});
