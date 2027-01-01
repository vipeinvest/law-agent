import { describe, expect, it } from 'vitest';
import { beyondText, beyondWeek, changeFrom, contractOn, contractsBetween, describeContract, replacedBy, sameContract } from '@/domain/contract';
import { evaluatePeriod } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type Employment, type TimeEntry } from '@/domain/types';
import { countAbsenceDays } from '@/domain/workday';

const full: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], startDate: '2025-01-01' };
const part = { ...full, weeklyMinutes: 1440, workDays: [1, 2, 3] };
/** 40 h until Wednesday 14 October 2026, then 24 h on Monday to Wednesday. */
const changed = changeFrom(full, part, '2026-10-15');
const evaluate = (employment: Employment, month = 10, entries: TimeEntry[] = [], absences: Absence[] = [], plannedMinutes?: Record<string, number>) => evaluatePeriod({ userId: 'u', year: 2026, month, rules: DEFAULT_RULES, employment, entries, absences, plannedMinutes, balanceStartMinutes: 0, now: '2027-06-01T00:00:00Z' });
const work = (date: string, minutes: number): TimeEntry => ({ id: date, userId: 'u', date, startAt: `${date}T06:00:00.000Z`, endAt: new Date(Date.parse(`${date}T06:00:00Z`) + (minutes + 30) * 60_000).toISOString(), breakMinutes: 30, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open' });
const target = (s: ReturnType<typeof evaluate>, from: string, to: string) => s.days.filter((d) => d.date >= from && d.date <= to).reduce((n, d) => n + d.targetMinutes, 0);

describe('contracts one after the other', () => {
  it('finds the contract of a day', () => {
    expect([contractOn(changed, '2026-10-14').weeklyMinutes, contractOn(changed, '2026-10-15').weeklyMinutes]).toEqual([2400, 1440]);
    expect(contractOn(changed, '2026-10-14').earlier).toBeUndefined();
    expect(contractOn(full, '2020-01-01')).toBe(full);
    // what only the later contract has does not leak into the earlier one
    const plan = changeFrom(full, { ...full, targetMode: 'plan', dailyPattern: { 1: 60 } }, '2026-10-15');
    expect(contractOn(plan, '2026-10-14')).toMatchObject({ targetMode: undefined, dailyPattern: undefined });
    expect(contractsBetween(changed, '2026-10-01', '2026-10-31').map((c) => [c.from, c.contract.weeklyMinutes])).toEqual([['2026-10-01', 2400], ['2026-10-15', 1440]]);
    expect(contractsBetween(changed, '2026-10-15', '2026-10-31')).toHaveLength(1);
  });

  it('contracts stored without vacation days keep the ones they were counted with', () => {
    const old = { ...changed, vacationDaysPerYear: 25, earlier: changed.earlier!.map(({ vacationDaysPerYear: _, ...e }) => e) };
    const next = changeFrom(old, { ...old, vacationDaysPerYear: 30 }, '2027-01-01');
    expect(next.earlier!.map((e) => e.vacationDaysPerYear)).toEqual([25, 25]);
    expect(contractOn(next, '2027-01-01').vacationDaysPerYear).toBe(30);
    expect(describeContract(next.earlier![0], next)).toBe('40:00 h, Mo–Fr, 25 Urlaubstage');
  });

  it('a new contract follows the last one and replaces those that begin on its day or later', () => {
    const third = changeFrom(changed, { ...changed, weeklyMinutes: 1800 }, '2027-02-01');
    expect(third.earlier!.map((e) => [e.until, e.weeklyMinutes])).toEqual([['2026-10-14', 2400], ['2027-01-31', 1440]]);
    expect(changeFrom(changed, { ...changed, weeklyMinutes: 1800 }, '2026-10-15')).toMatchObject({ weeklyMinutes: 1800, earlier: [{ until: '2026-10-14' }] });
    expect(changeFrom(third, { ...third, weeklyMinutes: 600 }, '2026-10-01').earlier!.map((e) => [e.until, e.weeklyMinutes])).toEqual([['2026-09-30', 2400]]);
    expect(changeFrom(third, { ...third, weeklyMinutes: 600 }, '2027-01-01').earlier!.map((e) => [e.until, e.weeklyMinutes])).toEqual([['2026-10-14', 2400], ['2026-12-31', 1440]]);
    expect([replacedBy(third, '2027-01-01'), replacedBy(third, '2027-02-02')]).toEqual([['2027-02-01'], []]);
    expect(changeFrom(full, part, '2025-01-01').earlier).toBeUndefined(); // from the hire date on: there is no time before
    expect(changeFrom({ ...full, startDate: '2026-06-01' }, part, '2026-06-01').earlier).toHaveLength(1); // hire date corrected with the same save
  });

  it('compares and describes', () => {
    expect(sameContract(full, { ...full, targetMode: 'contract', workDays: [5, 4, 3, 2, 1] })).toBe(true);
    expect(sameContract(full, { ...full, allIn: true })).toBe(false);
    expect(describeContract({ ...part, workDays: [1, 3], gleitzeit: true })).toBe('24:00 h, Mo, Mi, Gleitzeit');
    expect(describeContract(full)).toBe('40:00 h, Mo–Fr');
  });
});

describe('month calculation', () => {
  it('months before and after the change count by their own contract', () => {
    expect(evaluate(changed, 9)).toEqual(evaluate(full, 9));
    expect(evaluate(changed, 11)).toEqual(evaluate(part, 11));
    const october = evaluate(changed);
    expect(target(october, '2026-10-01', '2026-10-14')).toBe(10 * 480);
    expect(target(october, '2026-10-15', '2026-10-31')).toBe(6 * 480); // Monday to Wednesday, twice
  });

  it('extra hours of the week with the change count against both contracts together', () => {
    const days = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15'].map((d) => work(d, 480)); // Thursday is no work day any more
    expect(evaluate(changed, 10, days).mehrarbeitMinutes).toBe(480);
    expect(evaluate(full, 10, days).mehrarbeitMinutes).toBe(0);
  });

  it('the daily limit of flexitime applies from the day it was agreed', () => {
    const flexi = changeFrom(full, { ...full, gleitzeit: true }, '2026-10-15');
    const s = evaluate(flexi, 10, [work('2026-10-14', 570), work('2026-10-15', 570)]);
    expect(s.days.filter((d) => d.entries.length).map((d) => d.overtimeMinutes)).toEqual([90, 0]);
  });

  it('vacation costs the work days of the contract of each day', () => {
    const absences: Absence[] = [{ id: 'a', userId: 'u', dateFrom: '2026-10-12', dateTo: '2026-10-23', type: 'vacation', portion: 1, status: 'approved', note: null }];
    const count = (employment: Employment) => countAbsenceDays({ rules: DEFAULT_RULES, employment, absences, from: '2026-10-01', to: '2026-10-31' }).vacation;
    expect([count(full), count(changed), count(part)]).toEqual([10, 6, 6]);
    expect(evaluate(changed, 10, [], absences).absenceDays.vacation).toBe(6);
  });

  it('the target can change from contract to roster', () => {
    const plan = changeFrom(full, { ...full, targetMode: 'plan' }, '2026-10-15');
    const s = evaluate(plan, 10, [], [], { '2026-10-13': 300, '2026-10-20': 300 });
    expect(target(s, '2026-10-12', '2026-10-14')).toBe(3 * 480);
    // one shift, and the public holiday on Monday, 26 October, which nobody plans: it is credited in full
    expect(target(s, '2026-10-15', '2026-10-31')).toBe(300 + 480);
    expect(s.days.find((d) => d.date === '2026-10-26')!.creditMinutes).toBe(480);
  });

  it('a week never counts as more than one week of absence', () => {
    const more = changeFrom({ ...full, workDays: [1, 2, 3] }, full, '2026-10-15');
    const absences: Absence[] = [{ id: 'a', userId: 'u', dateFrom: '2026-10-12', dateTo: '2026-10-16', type: 'vacation', portion: 1, status: 'approved', note: null }];
    const entries: TimeEntry[] = [];
    for (let t = Date.parse('2026-06-01'); t < Date.parse('2026-11-08'); t += 86_400_000) {
      const d = new Date(t);
      const date = d.toISOString().slice(0, 10);
      if (d.getUTCDay() % 6 && !(date >= '2026-10-12' && date <= '2026-10-18')) entries.push(work(date, 565));
    }
    const codes = (e: Employment) => evaluate(e, 10, entries, absences).violations.filter((v) => v.code === 'AVG_17W_EXCEEDED').length;
    expect([codes(full), codes(more)]).toEqual([0, 0]);
  });

  it('shifts of the contract before do not use up vacation days of the roster contract', () => {
    const plan = changeFrom(full, { ...full, targetMode: 'plan', workDays: [1, 4, 5] }, '2026-10-15');
    const absences: Absence[] = [{ id: 'a', userId: 'u', dateFrom: '2026-10-15', dateTo: '2026-10-16', type: 'vacation', portion: 1, status: 'approved', note: null }];
    const s = evaluate(plan, 10, [], absences, { '2026-10-12': 480, '2026-10-13': 480, '2026-10-14': 480 });
    expect(s.absenceDays.vacation).toBe(2);
    // the days before a change count as without it, also when shifts follow in the same week
    const roster: Employment = { ...full, targetMode: 'plan', workDays: [1, 2, 3, 4, 5, 6] };
    const next = changeFrom(roster, { ...roster, workDays: [1, 2, 3], weeklyMinutes: 1440 }, '2026-08-01');
    const same = changeFrom(roster, roster, '2026-07-29');
    const off: Absence[] = [{ ...absences[0], dateFrom: '2026-07-27', dateTo: '2026-07-31' }];
    const shifts = { '2026-08-01': 480, '2026-08-02': 480 };
    const july = (e: Employment) => evaluate(e, 7, [], off, shifts).days;
    expect(july(next)).toEqual(july(roster));
    expect(july(same)).toEqual(july(roster));
  });

  it('a part-time contract that has no work day in the week makes no extra hours', () => {
    const flexi: Employment = { ...full, gleitzeit: true };
    const absences: Absence[] = [{ id: 'a', userId: 'u', dateFrom: '2026-10-30', dateTo: '2026-10-30', type: 'unpaid', portion: 1, status: 'approved', note: null }];
    const days = ['2026-10-27', '2026-10-28', '2026-10-29'].map((d) => work(d, 600));
    const sunday = changeFrom(flexi, { ...flexi, weeklyMinutes: 1200 }, '2026-11-01');
    expect([evaluate(flexi, 11, days, absences).mehrarbeitMinutes, evaluate(sunday, 11, days, absences).mehrarbeitMinutes]).toEqual([0, 0]);
    expect(evaluate(sunday, 10, days, absences).mehrarbeitMinutes).toBe(0);
    const left: Employment = { ...flexi, endDate: '2026-09-29' };
    const late = changeFrom(left, { ...left, weeklyMinutes: 1200 }, '2026-10-01');
    const september = ['2026-09-28', '2026-09-29'].map((d) => work(d, 600));
    expect(evaluate(late, 9, september).mehrarbeitMinutes).toBe(evaluate(left, 9, september).mehrarbeitMinutes);
  });
});

describe('a contract longer than the week of the company', () => {
  const rules = { ...DEFAULT_RULES, normalWeeklyMinutes: 2310, overtimeThresholdWeeklyMinutes: 2310 };
  it('says how much overtime every whole week brings', () => {
    expect(beyondWeek(full, rules)).toBe(90);
    expect(beyondText(full, rules)).toBe('Der Vertrag hat 40:00 h pro Woche, Überstunden beginnen bei euch nach 38:30 h. In jeder vollen Woche entstehen deshalb 1:30 h Überstunden.');
    // and that is what the month is calculated with
    const week = ['05', '06', '07', '08', '09'].map((d) => work(`2026-10-${d}`, 480));
    const month = evaluatePeriod({ userId: 'u', year: 2026, month: 10, rules, employment: full, entries: week, absences: [], balanceStartMinutes: 0 });
    expect(month.overtimeMinutes).toBe(90);
  });
  it('says nothing where no overtime comes from it', () => {
    for (const c of [part, { ...full, weeklyMinutes: 2310 }, { ...full, allIn: true }, { ...full, azgExempt: true }, { ...full, recordsTime: false }]) expect(beyondWeek(c, rules)).toBe(0);
    expect(beyondWeek({ ...full, weeklyMinutes: 2700 }, DEFAULT_RULES)).toBe(0); // from 40 hours on it is the law
    expect(beyondWeek({ ...full, gleitzeit: true }, { ...rules, overtimeAccount: { from: '2026-01', overtime: 'pay', extra: 'pay', surcharge: 'pay', percent50: 50, percent100: 100 } })).toBe(0);
  });
});
