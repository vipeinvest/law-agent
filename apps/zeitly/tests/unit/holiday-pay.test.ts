import { describe, expect, it } from 'vitest';
import { evaluatePeriod } from '@/domain/rules';
import { accountKey, DEFAULT_OVERTIME } from '@/domain/settlement';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';
import { addDays, eachDay, isoWeekday, localDateTimeToInstant } from '@/domain/time';
import { balanceOf } from '@/domain/workday';
import { wageValues } from '@/lib/export/wages';

const org: OrgRules = { ...DEFAULT_RULES, holidayPayFrom: '2026-05', overtimeAccount: { ...DEFAULT_OVERTIME, from: '2026-05' } };
const [LABOUR, ASCENSION, WHIT_MONDAY] = ['2026-05-01', '2026-05-14', '2026-05-25'];
const entry = (date: string, start = '08:00', end = '16:30', breakMinutes = 30): TimeEntry =>
  ({ id: `${date}${start}`, date, startAt: localDateTimeToInstant(date, start, 'Europe/Vienna'), endAt: localDateTimeToInstant(end <= start ? addDays(date, 1) : date, end, 'Europe/Vienna'), breakMinutes, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null }) as unknown as TimeEntry;
const workdays = [...eachDay('2026-05-01', '2026-05-31')].filter((d) => isoWeekday(d) <= 5 && ![LABOUR, ASCENSION, WHIT_MONDAY].includes(d));
const run = (more: TimeEntry[], emp: Partial<Employment> = {}, rules: OrgRules = org, usual: TimeEntry[] = workdays.map((d) => entry(d)), month = 5, input: object = {}) =>
  evaluatePeriod({ year: 2026, month, rules, employment: { ...DEFAULT_EMPLOYMENT, startDate: '2026-01-01', ...emp }, absences: [], balanceStartMinutes: 0, trailing17wAverageMinutes: null, now: '2026-12-31T08:00:00Z', entries: [...usual, ...more], ...input } as unknown as Parameters<typeof evaluatePeriod>[0]);

const night = (date: string) => entry(date, '22:00', '06:00', 0);

describe('work on public holidays that is paid', () => {
  it('leaves the account and is reported once, beside the paid holiday', () => {
    const s = run([entry(ASCENSION)]);
    expect(s).toMatchObject({ holidayMinutes: 480, holidayPaidMinutes: 480, overtimeMinutes: 0, balanceEndMinutes: 0 });
    expect(balanceOf(s.days.find((d) => d.date === ASCENSION)!)).toBe(0);
    const wages = wageValues(s, DEFAULT_EMPLOYMENT);
    expect(wages).toMatchObject({ holidayPay: 8, holidayWork: 8, holiday: 3, normal: workdays.length * 8 });
  });

  it('stays time without the rule, before its first month, and where time off is agreed', () => {
    for (const s of [run([entry(ASCENSION)], {}, { ...org, holidayPayFrom: null }), run([entry(ASCENSION)], {}, { ...org, holidayPayFrom: '2026-06' }), run([entry(ASCENSION)], { holidayRule: 'time' }), run([entry(ASCENSION)], { allIn: true })]) {
      expect(s.balanceEndMinutes).toBe(480);
      expect(s).not.toHaveProperty('holidayPaidMinutes');
    }
    expect(run([entry(ASCENSION)], { allIn: true, holidayRule: 'pay' })).toMatchObject({ holidayPaidMinutes: 480, balanceEndMinutes: 0 });
    expect(run([entry(ASCENSION)], { recordsTime: false })).not.toHaveProperty('holidayPaidMinutes');
  });

  it('pays no more than the holiday is worth; what goes beyond is overtime', () => {
    expect(run([entry(ASCENSION, '08:00', '18:30')])).toMatchObject({ holidayPaidMinutes: 480, overtimeMinutes: 120, balanceEndMinutes: 0, settlement: { paid50: 0, paid100: 120 } });
    // flexitime: ten hours are a normal day, two of them stay as credit
    expect(run([entry(ASCENSION, '08:00', '18:30')], { gleitzeit: true })).toMatchObject({ holidayPaidMinutes: 480, overtimeMinutes: 0, balanceEndMinutes: 120 });
    expect(run([entry(ASCENSION, '08:00', '12:00', 0)])).toMatchObject({ holidayPaidMinutes: 240, balanceEndMinutes: 0 });
  });

  it('part-time: hours paid as work on a holiday are not extra hours as well', () => {
    const emp = { weeklyMinutes: 1200 };
    const usual = workdays.map((d) => entry(d, '08:00', '12:00', 0));
    expect(run([entry(ASCENSION, '08:00', '12:00', 0)], emp, org, usual)).toMatchObject({ holidayPaidMinutes: 240, mehrarbeitMinutes: 0, balanceEndMinutes: 0 });
    // two hours more than the day would have had
    expect(run([entry(ASCENSION, '08:00', '14:00', 0)], emp, org, usual)).toMatchObject({ holidayPaidMinutes: 240, mehrarbeitMinutes: 120, balanceEndMinutes: 120 });
    expect(run([entry(ASCENSION, '08:00', '12:00', 0)], emp, { ...org, holidayPayFrom: null }, usual)).toMatchObject({ mehrarbeitMinutes: 240, balanceEndMinutes: 240 });
  });

  it('a holiday on a day that is free anyway, on a Sunday, or only in the company', () => {
    const none = { holidayMinutes: 480, overtimeMinutes: 0 };
    // Assumption Day 2026 is a Saturday, All Saints a Sunday
    for (const [date, month] of [['2026-08-15', 8], ['2026-11-01', 11]] as const) {
      const s = run([entry(date)], {}, org, [], month);
      expect(s).toMatchObject(none);
      expect(s).not.toHaveProperty('holidayPaidMinutes');
    }
    expect(run([entry('2026-11-01')], { workDays: [1, 2, 3, 4, 5, 6, 7] }, org, [], 11)).not.toHaveProperty('holidayPaidMinutes');
    expect(run([entry(ASCENSION)], { workDays: [1, 2, 3] })).not.toHaveProperty('holidayPaidMinutes');
    expect(run([entry('2026-05-20')], {}, { ...org, extraHolidays: { '05-20': 1 } }, [])).not.toHaveProperty('holidayPaidMinutes');
  });

  it('by the clock: a night shift counts with the hours that lie in the holiday', () => {
    const usual = workdays.filter((d) => d !== '2026-05-13' && d !== '2026-05-15').map((d) => entry(d));
    expect(run([night(ASCENSION)], {}, org, usual).holidayPaidMinutes).toBe(120);
    // six hours of the first night and two of the second
    expect(run([night('2026-05-13'), night(ASCENSION)], {}, org, usual).holidayPaidMinutes).toBe(480);
  });

  it('a night shift that only ends on the holiday was the work of the day before, and leaves no debt', () => {
    const usual = workdays.filter((d) => d !== '2026-05-13').map((d) => entry(d));
    const parts = [entry('2026-05-13', '22:00', '00:00', 0), entry(ASCENSION, '00:00', '06:00', 0)];
    for (const list of [[night('2026-05-13')], parts]) {
      const s = run(list, {}, org, usual);
      expect(s).toMatchObject({ holidayMinutes: 360, balanceEndMinutes: 0 });
      expect(s).not.toHaveProperty('holidayPaidMinutes');
    }
    // the account begins on the holiday, or the shift is from the month before
    expect(run([night('2026-05-13')], { trackingStart: ASCENSION }, org, usual)).toMatchObject({ balanceEndMinutes: 0 });
    expect(run([night('2026-04-30')])).toMatchObject({ balanceEndMinutes: 0 });
  });

  it('no minute is paid as overtime and as work on the holiday', () => {
    const usual = workdays.filter((d) => d !== '2026-05-13' && d !== '2026-05-15').map((d) => entry(d));
    // 18:00 to 06:00: four hours of overtime from 2 o'clock on, so two normal hours of the first shift lie in the holiday
    const long = entry('2026-05-13', '18:00', '06:00', 0);
    expect(run([long, entry('2026-05-15')], {}, org, usual)).toMatchObject({ overtimeMinutes: 240, balanceEndMinutes: 0 });
    expect(run([long, night(ASCENSION), entry('2026-05-15')], {}, org, usual)).toMatchObject({ holidayPaidMinutes: 240, balanceEndMinutes: 240 });
    // beyond the hours of its week: the whole night from Sunday to Whit Monday
    const sunday = night('2026-05-24');
    expect(run([sunday])).toMatchObject({ overtimeMinutes: 480, balanceEndMinutes: 0 });
    expect(run([sunday, night(WHIT_MONDAY)])).toMatchObject({ overtimeMinutes: 480, holidayPaidMinutes: 120, balanceEndMinutes: 360 });
    // long days without overtime in between
    expect(run([entry(ASCENSION, '08:00', '18:30')], { weeklyMinutes: 2400, workDays: [1, 2, 3, 4] }, { ...org, overtimeAccount: null }, [])).toMatchObject({ holidayPaidMinutes: 480, overtimeMinutes: 120 });
  });

  it('is the same however the shift was booked', () => {
    const one = run([entry(ASCENSION, '14:00', '02:00', 0)]);
    const two = run([{ ...entry(ASCENSION, '14:00', '00:30', 0) }, entry('2026-05-15', '00:30', '02:00', 0)]);
    for (const s of [one, two]) expect(s).toMatchObject({ holidayPaidMinutes: 480, overtimeMinutes: 240 });
  });

  it('a roster or contract beyond 40 hours: overtime that was planned does not become a debt', () => {
    const six = ['2026-05-11', '2026-05-12', '2026-05-13', ASCENSION, '2026-05-15', '2026-05-16'];
    const plannedMinutes = Object.fromEntries(six.map((d) => [d, 480]));
    const emp = { targetMode: 'plan' as const, startDate: '2026-05-11', endDate: '2026-05-17' };
    const roster = (rules: OrgRules) => run([], emp, rules, six.map((d) => entry(d)), 5, { plannedMinutes });
    expect(roster(org)).toMatchObject({ overtimeMinutes: 480, holidayPaidMinutes: 480, balanceEndMinutes: 0 });
    expect(roster({ ...org, holidayPayFrom: null })).toMatchObject({ overtimeMinutes: 480, balanceEndMinutes: 480 });
    const nine = workdays.map((d) => entry(d, '08:00', '17:30'));
    expect(run([entry(ASCENSION, '08:00', '17:30')], { weeklyMinutes: 2700 }, org, nine).balanceEndMinutes).toBe(run([], { weeklyMinutes: 2700 }, org, nine).balanceEndMinutes);
  });

  it('planned overtime is the same when a night shift was booked in two parts', () => {
    const emp = { weeklyMinutes: 2700, startDate: '2026-04-06', endDate: '2026-04-12' }; // Easter Monday and its week
    const days = [...eachDay('2026-04-06', '2026-04-10')];
    const parts = days.flatMap((d) => [entry(d, '21:00', '00:00', 0), entry(addDays(d, 1), '00:00', '06:00', 0)]);
    for (const holidayPayFrom of ['2026-04', null]) {
      const rules = { ...org, holidayPayFrom, overtimeAccount: { ...DEFAULT_OVERTIME, from: '2026-04' } };
      const [one, two] = [days.map((d) => entry(d, '21:00', '06:00', 0)), parts].map((list) => run([], emp, rules, list, 4));
      expect([two.balanceEndMinutes, two.overtimeMinutes, two.holidayPaidMinutes]).toEqual([one.balanceEndMinutes, one.overtimeMinutes, one.holidayPaidMinutes]);
      expect(one.balanceEndMinutes).toBe(holidayPayFrom ? 360 : 540);
    }
  });

  it('hours paid for a holiday at the end of a week are not its overtime at 100 %', () => {
    // Tuesday to Saturday; the Monday was the extra day, Assumption Day is the Saturday
    const emp = { workDays: [2, 3, 4, 5, 6], startDate: '2026-08-10', endDate: '2026-08-16' };
    const list = [...eachDay('2026-08-10', '2026-08-15')].map((d) => entry(d));
    expect(run([], emp, org, list, 8)).toMatchObject({ holidayPaidMinutes: 480, overtime50Minutes: 480, overtime100Minutes: 0, balanceEndMinutes: 0 });
    expect(run([], emp, { ...org, holidayPayFrom: null }, list, 8)).toMatchObject({ overtime50Minutes: 0, overtime100Minutes: 480, balanceEndMinutes: 480 });
  });

  it('leaves no odd minutes when the company rounds', () => {
    expect(run([entry(ASCENSION, '08:07', '16:00', 0)], {}, { ...org, roundingMinutes: 15 })).toMatchObject({ holidayPaidMinutes: 480, balanceEndMinutes: 0 });
  });

  it('a week across two months counts what the month before has paid', () => {
    // the national holiday is a Monday, its week ends on 1 November
    const emp = { weeklyMinutes: 1200 };
    const list = [...eachDay('2026-10-26', '2026-10-30')].map((d) => entry(d, '08:00', '12:00', 0));
    const extra = (rules: OrgRules, before?: Record<string, number | 'pay' | 'time'>) => run([], emp, rules, list, 11, { holidayPayBefore: before }).mehrarbeitMinutes;
    const never = { ...org, holidayPayFrom: null };
    expect([extra(org), extra(never)]).toEqual([0, 240]);
    expect([extra(never, { '2026-10-26': 240 }), extra(never, { '2026-10-26': 'pay' })]).toEqual([0, 0]);
    expect([extra(org, { '2026-10-26': 0 }), extra(org, { '2026-10-26': 'time' })]).toEqual([240, 240]);
  });

  it('whoever works on a holiday gets every hour once, on top of what staying at home would have brought', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let paidOnce = 0;
    for (let i = 0; i < 600; i++) {
      const weeklyMinutes = [960, 1200, 1500, 2100, 2310, 2400, 2700, 2880][rnd(8)];
      const roster = !rnd(3);
      const emp = { weeklyMinutes, workDays: [[1, 2, 3, 4, 5], [1, 2, 3, 4], [2, 4, 6], [1, 2, 3, 4, 5, 6]][rnd(4)], gleitzeit: !roster && !rnd(3), ...(roster ? { targetMode: 'plan' as const } : {}) };
      const nights = !rnd(3);
      const list = [...eachDay('2026-05-01', '2026-05-31')].filter(() => rnd(4)).map((d) => (nights ? entry(d, `${18 + rnd(5)}:00`, `0${2 + rnd(4)}:00`, 0) : entry(d, '08:00', `${String(10 + rnd(10)).padStart(2, '0')}:00`, 0)));
      const plannedMinutes = roster ? Object.fromEntries([...eachDay('2026-05-01', '2026-05-31')].filter((d) => emp.workDays.includes(isoWeekday(d))).map((d) => [d, 240 + 60 * rnd(6)])) : undefined;
      const rules = { ...org, overtimeAccount: { ...org.overtimeAccount!, extra: 'pay' as const } };
      const home = list.filter((e) => ![LABOUR, ASCENSION, WHIT_MONDAY].includes(e.date));
      const [paid, kept, away] = [run([], emp, rules, list, 5, { plannedMinutes }), run([], emp, { ...rules, holidayPayFrom: null }, list, 5, { plannedMinutes }), run([], emp, rules, home, 5, { plannedMinutes })];
      const hours = (s: typeof paid) => (s.settlement!.paid50 + s.settlement!.paid100 + s.settlement!.paidExtra) + (s.holidayPaidMinutes ?? 0) + s.balanceEndMinutes;
      const on = `${i}: ${JSON.stringify(emp)}`;
      expect(hours(paid), on).toBe(hours(kept));
      expect(paid.overtimeMinutes, on).toBe(kept.overtimeMinutes);
      expect(paid.mehrarbeitMinutes, on).toBeLessThanOrEqual(kept.mehrarbeitMinutes);
      expect(hours(paid) - hours(away), on).toBeGreaterThanOrEqual(paid.workedMinutes - away.workedMinutes);
      // what is paid for the holiday comes on top of everything that somebody at home would have
      expect(hours(paid) - (paid.holidayPaidMinutes ?? 0), on).toBeGreaterThanOrEqual(hours(away));
      expect(paid.holidayPaidMinutes ?? 0, on).toBeLessThanOrEqual(paid.holidayMinutes);
      if (paid.holidayPaidMinutes) paidOnce++;
    }
    expect(paidOnce).toBeGreaterThan(300);
  });

  it('shows in what somebody confirms with the month', () => {
    const [paid, kept] = [run([entry(ASCENSION)]), run([entry(ASCENSION)], { holidayRule: 'time' })];
    expect(accountKey(paid)).not.toBe(accountKey(kept));
    expect(accountKey(run([], {}, org))).toBe(accountKey(run([], {}, { ...org, holidayPayFrom: null })));
  });
});
