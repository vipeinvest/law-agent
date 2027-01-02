import { describe, expect, it } from 'vitest';
import { diffDays } from '@/domain/time';
import { afterEnd, entitlementOf, openAtMost, vacationAtEnd } from '@/domain/vacation';
import { DEFAULT_EMPLOYMENT, type Employment, type OrgRules } from '@/domain/types';

const emp = (e: Partial<Employment>): Employment => ({ ...DEFAULT_EMPLOYMENT, vacationDaysPerYear: 25, ...e });
const months = (startDate: string, year = Number(startDate.slice(0, 4)), days = 25) => entitlementOf(emp({ startDate, vacationDaysPerYear: days }), year, { firstYearVacation: 'months' });
const account = (v: object) => ({ year: 2027, available: 25, entitlement: 25, carryOver: 0, start: null, corrections: 0, taken: 0, ahead: 0, ...v });

describe('vacation of the first year', () => {
  it('is whole when the waiting time is over by New Year, otherwise a twelfth per month begun, in whole days', () => {
    expect(['2027-01-04', '2027-07-01', '2027-07-02', '2027-08-01', '2027-08-31', '2027-12-31'].map((d) => months(d))).toEqual([25, 25, 13, 11, 11, 3]);
    expect(months('2017-08-01', 2017, 30)).toBe(13); // 30 working days, five months
    expect(months('2027-07-02', 2027, 24)).toBe(12);
    expect(months('2027-08-01', 2028)).toBe(25);
    expect(entitlementOf(emp({ startDate: '2027-12-31' }), 2027, { firstYearVacation: 'full' })).toBe(25);
  });
});

describe('open vacation on the last day', () => {
  const at = (e: Partial<Employment>, v: object) => {
    const [person, a] = [emp({ startDate: '2020-01-01', ...e }), account(v)];
    return vacationAtEnd(person, { ...a, after: afterEnd(person, a.year, a.entitlement, { firstYearVacation: 'full' }) });
  };
  it('counts days across the change of the clock', () => {
    expect([diffDays('2027-03-01', '2027-04-01'), diffDays('2027-01-01', '2027-12-31'), diffDays('2028-01-01', '2028-12-31')]).toEqual([31, 364, 365]);
  });
  it('gives earlier years in full and the last one by calendar days', () => {
    expect(at({ endDate: '2027-03-31' }, { available: 30, carryOver: 5, taken: 3 })).toMatchObject({ days: 8.16, over: 0, after: 18.84, used: 3 });
    expect(at({ endDate: '2027-12-31' }, {})).toMatchObject({ days: 25, after: 0 });
    expect(at({ endDate: '2027-01-01' }, {}).days).toBe(0.07);
  });
  it('is never below zero, but says how much was taken beyond the share', () => {
    expect(at({ endDate: '2027-03-31' }, { taken: 5, ahead: 5 })).toMatchObject({ days: 0, over: 3.84, used: 10 });
  });
  it('takes the days from the start of the job when that lies in the same year', () => {
    const hired = { startDate: '2027-08-01', endDate: '2027-10-31' };
    expect(at(hired, {}).days).toBe(6.3);
    // the same, whatever the company grants in the first year
    expect(at(hired, { available: 11, entitlement: 11 }).days).toBe(6.3);
  });
  it('never adds days because the first year was rounded', () => {
    expect(at({ startDate: '2027-08-01', endDate: '2027-12-31', vacationDaysPerYear: 24 }, { available: 10, entitlement: 10 })).toMatchObject({ days: 10, after: 0 });
  });
  it('works from a number that was entered during the year', () => {
    expect(at({ endDate: '2027-06-30' }, { available: 20, carryOver: null, start: { date: '2027-03-01', days: 22 }, corrections: -2, taken: 4 })).toMatchObject({ days: 3.4, corrections: -2 });
  });
  it('of a job that lasts less than a year is the share of the whole time, in both calendar years together', () => {
    const season = emp({ startDate: '2027-12-04', endDate: '2028-04-02', vacationDaysPerYear: 30 });
    for (const rule of ['full', 'months'] as const) {
      const rules = { firstYearVacation: rule };
      const [first, second] = [2027, 2028].map((y) => entitlementOf(season, y, rules));
      const open = first - afterEnd(season, 2027, first, rules) + second - afterEnd(season, 2028, second, rules);
      // 121 days of 366
      expect(open, rule).toBeCloseTo(9.92, 2);
    }
    // a whole year and more goes by calendar years
    const longer = emp({ startDate: '2027-12-04', endDate: '2028-12-31' });
    expect([afterEnd(longer, 2027, 25, { firstYearVacation: 'full' }), afterEnd(longer, 2028, 25, { firstYearVacation: 'full' })]).toEqual([0, 0]);
  });
  it('a job of exactly one year has one entitlement', () => {
    for (const [startDate, endDate] of [['2027-07-01', '2028-06-30'], ['2027-02-01', '2028-01-31'], ['2027-03-01', '2028-02-29']]) {
      const year = emp({ startDate, endDate });
      const rules = { firstYearVacation: 'full' } as const;
      expect(25 - afterEnd(year, 2027, 25, rules) + 25 - afterEnd(year, 2028, 25, rules), startDate).toBe(25);
    }
  });
  it('of a season goes on with what was entered in its second calendar year, and asks to look at it', () => {
    const season = emp({ startDate: '2027-12-01', endDate: '2028-04-10' });
    const entered = (days: number) => {
      const start = { date: '2028-02-01', days };
      return vacationAtEnd(season, { ...account({ year: 2028, available: days, carryOver: null, start }), after: afterEnd(season, 2028, 25, { firstYearVacation: 'full' }, days) });
    };
    // less than the share of the whole season: the share without the days taken; a whole year's worth: that share
    expect([entered(7), entered(25)].map((v) => [v.days, v.over, v.check])).toEqual([[7, 0, 'start'], [9.02, 0, 'start']]);
  });
});

describe('what may be open of somebody hired not long ago, without vacation so far', () => {
  const full = { firstYearVacation: 'full' } as const;
  // what is left once it is entered, as the account reckons
  const left = (e: Employment, year: number, rules: Pick<OrgRules, 'firstYearVacation'> = full) => {
    const days = openAtMost(e, year, rules)!;
    return Math.round((days - afterEnd(e, year, entitlementOf(e, year, rules), rules, days)) * 100) / 100;
  };
  it('is the share of a season, whether it is entered before or after New Year', () => {
    const season = emp({ startDate: '2026-12-05', endDate: '2027-04-11', vacationDaysPerYear: 30 });
    expect([openAtMost(season, 2026, full), openAtMost(season, 2027, full)]).toEqual([30, 10.52]);
    expect([left(season, 2026), left(season, 2027)]).toEqual([10.52, 10.52]);
    const summer = emp({ startDate: '2027-05-01', endDate: '2027-09-30', vacationDaysPerYear: 25 });
    expect(left(summer, 2027)).toBe(10.48);
  });
  it('is what the calendar years since the first day bring', () => {
    expect(openAtMost(emp({ startDate: '2026-11-01' }), 2027, full)).toBe(50);
    expect(openAtMost(emp({ startDate: '2026-11-01' }), 2027, { firstYearVacation: 'months' })).toBe(30);
    expect(openAtMost(emp({ startDate: '2027-01-04' }), 2027, full)).toBe(25);
  });
  it('is not known of those who are there for longer, or whose first day nobody has entered', () => {
    expect(openAtMost(emp({ startDate: '2025-12-31' }), 2027, full)).toBe(null);
    expect(openAtMost(emp({}), 2027, full)).toBe(null);
    // not there yet, and gone already
    expect(openAtMost(emp({ startDate: '2028-01-03' }), 2027, full)).toBe(null);
    expect(openAtMost(emp({ startDate: '2026-02-01', endDate: '2026-12-31' }), 2027, full)).toBe(null);
  });
});
