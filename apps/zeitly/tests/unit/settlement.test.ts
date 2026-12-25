import { describe, expect, it } from 'vitest';
import { DEFAULT_OVERTIME, overtimeRulesFor, settle, type OvertimePart, type OvertimeRules } from '@/domain/settlement';
import { evaluatePeriod, liveHints } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';
import { eachDay, isoWeekday, localDateTimeToInstant } from '@/domain/time';

const rules: OvertimeRules = { ...DEFAULT_OVERTIME, from: '2026-09' };
const part = (over: Partial<OvertimePart> = {}): OvertimePart => ({ ot50: 600, ot100: 120, extra: 0, allIn: false, before: false, planned: 0, ...over });
const base = { rules, allIn: false, parts: [part()] };
const split = (pay50: number, pay100 = 0, payExtra = 0) => ({ mode: 'split' as const, pay50, pay100, payExtra });

describe('settling overtime', () => {
  it('pays by the rule and takes the hours off the account', () => {
    expect(settle(base)).toMatchObject({ rule: 'pay', decided: null, paid50: 600, paid100: 120, kept50: 0, bonus: 0, balance: -720 });
    expect(settle({ ...base, parts: [] })).toMatchObject({ rule: 'pay', balance: 0 });
  });

  it('keeps hours with their surcharge as time', () => {
    const keep = { ...base, rules: { ...rules, overtime: 'time' as const } };
    expect(settle(keep)).toMatchObject({ paid50: 0, kept50: 600, kept100: 120, bonus: 420, bonusPaid: false, balance: 420 });
    expect(settle({ ...keep, rules: { ...keep.rules, surcharge: 'pay' } })).toMatchObject({ kept50: 600, bonus: 0, bonusPaid: true, balance: 0 });
  });

  it('splits, but never pays more than there is', () => {
    expect(settle({ ...base, decision: split(360) })).toMatchObject({ decided: 'split', paid50: 360, kept50: 240, paid100: 0, kept100: 120, bonus: 240, balance: -120 });
    expect(settle({ ...base, parts: [part({ ot50: 200, ot100: 0 }), part({ ot50: 400 })], decision: split(360) })).toMatchObject({ paid50: 360, kept50: 240, balance: -120 });
    expect(settle({ ...base, decision: split(9000, 9000, 9000) })).toMatchObject({ paid50: 600, paid100: 120, paidExtra: 0, balance: -720 });
  });

  it('extra hours of part-time work follow their own rule and get no surcharge', () => {
    const parts = [part({ ot50: 60, ot100: 0, extra: 300 })];
    expect(settle({ ...base, parts })).toMatchObject({ paid50: 60, paidExtra: 0, keptExtra: 300, bonus: 0, balance: -60 });
    expect(settle({ ...base, parts, own: 'pay' })).toMatchObject({ paidExtra: 300, balance: -360 });
  });

  it('all-in: covered, unless the person or a decision says otherwise', () => {
    const allIn = { ...base, allIn: true, parts: [part({ allIn: true })] };
    expect(settle(allIn)).toMatchObject({ rule: 'covered', paid50: 0, paid100: 0, kept50: 0, covered: 720, balance: -720 });
    expect(settle({ ...allIn, own: 'time' })).toMatchObject({ kept50: 600, bonus: 0, covered: 0, balance: 0 });
    expect(settle({ ...allIn, decision: { ...split(0), mode: 'pay' } })).toMatchObject({ paid50: 600, covered: 0, balance: -720 });
    expect(settle({ ...allIn, decision: split(60) })).toMatchObject({ paid50: 60, kept50: 540, covered: 0 });
    // only the days of the all-in contract
    expect(settle({ ...allIn, parts: [part(), part({ allIn: true })] })).toMatchObject({ rule: 'pay', paid50: 600, covered: 720, balance: -1440 });
  });

  it('hours from before the account are paid without lowering it, and not kept', () => {
    const parts = [part({ ot100: 0 }), part({ ot50: 100, ot100: 0, before: true })];
    expect(settle({ ...base, parts })).toMatchObject({ paid50: 700, balance: -600 });
    expect(settle({ ...base, parts, own: 'time' })).toMatchObject({ kept50: 600, bonus: 300, balance: 300 });
  });

  it('planned overtime is not in the account yet: paid it changes nothing, kept it is added', () => {
    const parts = [part({ ot50: 240, ot100: 0, planned: 240 })];
    expect(settle({ ...base, parts }).balance).toBe(0);
    expect(settle({ ...base, parts, own: 'time' })).toMatchObject({ kept50: 240, bonus: 120, balance: 360 });
  });

  it('counts from its first month on', () => {
    expect(overtimeRulesFor({ overtimeAccount: rules }, 2026, 8)).toBeNull();
    expect(overtimeRulesFor({ overtimeAccount: rules }, 2026, 9)).toBe(rules);
    expect(overtimeRulesFor({ overtimeAccount: rules }, 2027, 1)).toBe(rules);
    expect(overtimeRulesFor({}, 2026, 9)).toBeNull();
  });
});

describe('the month', () => {
  const org: OrgRules = { ...DEFAULT_RULES, overtimeAccount: rules };
  const entry = (date: string, end: string): TimeEntry => ({
    id: date, date, startAt: localDateTimeToInstant(date, '08:00', 'Europe/Vienna'), endAt: localDateTimeToInstant(date, end, 'Europe/Vienna'), breakMinutes: 30, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null,
  }) as unknown as TimeEntry;
  const month = (emp: Partial<Employment>, end: (week: number) => string, r: OrgRules = org, more: object = {}) =>
    evaluatePeriod({
      year: 2026, month: 9, rules: r, employment: { ...DEFAULT_EMPLOYMENT, startDate: '2026-01-01', ...emp }, absences: [], balanceStartMinutes: 0, trailing17wAverageMinutes: null, now: '2026-10-05T08:00:00Z', ...more,
      entries: (more as { entries?: TimeEntry[] }).entries ?? [...eachDay('2026-09-01', '2026-09-30')].filter((d) => isoWeekday(d) <= 5).map((d) => entry(d, end(Math.floor((Date.parse(d) - Date.parse('2026-08-31')) / 6048e5)))),
    } as unknown as Parameters<typeof evaluatePeriod>[0]);

  it('paid hours leave the account, and without the rule nothing changes', () => {
    const off = month({}, () => '17:30', DEFAULT_RULES);
    expect(off).toMatchObject({ overtimeMinutes: 22 * 60, balanceEndMinutes: 22 * 60 });
    expect(off).not.toHaveProperty('settlement');
    expect(month({}, () => '17:30')).toMatchObject({ overtimeMinutes: 22 * 60, balanceEndMinutes: 0, settlement: { paid50: 22 * 60 } });
    expect(month({}, () => '17:30', org, { decision: { mode: 'time', pay50: 0, pay100: 0, payExtra: 0 } }).balanceEndMinutes).toBe(33 * 60);
  });

  it('flexitime: long and short weeks even out, only what goes over 10 hours a day or 50 a week is overtime', () => {
    const s = month({ gleitzeit: true }, (w) => (w % 2 ? '17:30' : '15:30'));
    expect(s.overtimeMinutes).toBe(0);
    expect(s.balanceEndMinutes).toBe(month({ gleitzeit: true }, (w) => (w % 2 ? '17:30' : '15:30'), DEFAULT_RULES).balanceEndMinutes);
    const long = month({ gleitzeit: true }, () => '19:30'); // 11 h a day
    expect(long.overtimeMinutes).toBe(22 * 60);
    expect(long.balanceEndMinutes).toBe(44 * 60);
  });

  it('bookings change the balance, and people without time records have no settlement', () => {
    const bookings = [{ id: 'a', kind: 'correction', minutes: -90, reason: 'x' }];
    expect(month({}, () => '16:30', DEFAULT_RULES, { bookings })).toMatchObject({ balanceEndMinutes: -90, bookings });
    expect(month({ recordsTime: false }, () => '17:30')).not.toHaveProperty('settlement');
  });

  it('long days that the contract agrees on are no overtime', () => {
    const long = { dailyPattern: { 1: 540, 2: 540, 3: 540, 4: 540, 5: 240 } };
    const days = (d: string) => (isoWeekday(d) === 5 ? '12:00' : '17:30');
    const s = month(long, () => '17:30', org, { entries: [...eachDay('2026-09-01', '2026-09-30')].filter((d) => isoWeekday(d) <= 5).map((d) => ({ ...entry(d, days(d)), breakMinutes: isoWeekday(d) === 5 ? 0 : 30 })) });
    expect(s).toMatchObject({ overtimeMinutes: 0, balanceEndMinutes: 0 });
    // an hour more on each of them is
    const more = month({ workDays: [1, 2, 3, 4] }, () => '19:30', org, { entries: [...eachDay('2026-09-07', '2026-09-10')].map((d) => entry(d, '19:30')) });
    expect(more.settlement).toMatchObject({ paid50: 240 });
  });

  it('overtime that the roster planned is paid, but the target had it already', () => {
    const plan = Object.fromEntries([...eachDay('2026-09-07', '2026-09-10')].map((d) => [d, 720]));
    const s = month({ targetMode: 'plan' }, () => '', org, { plannedMinutes: plan, entries: [...eachDay('2026-09-07', '2026-09-10')].map((d) => entry(d, '20:30')) });
    expect(s).toMatchObject({ targetMinutes: 48 * 60, overtimeMinutes: 16 * 60, balanceEndMinutes: 0, settlement: { paid50: 16 * 60 } });
  });

  it('a roster that spreads the contract over four long days plans no overtime', () => {
    const plan = Object.fromEntries([...eachDay('2026-09-07', '2026-09-10')].map((d) => [d, 600]));
    const s = month({ targetMode: 'plan', overtimeRule: 'time' }, () => '', org, { plannedMinutes: plan, entries: [...eachDay('2026-09-07', '2026-09-10')].map((d) => entry(d, '18:30')) });
    expect(s).toMatchObject({ targetMinutes: 2400, overtimeMinutes: 0, balanceEndMinutes: 0 });
  });

  it('with a roster, days that count anyway are no planned overtime', () => {
    const six = [...eachDay('2026-09-07', '2026-09-12')];
    const plan = Object.fromEntries(six.map((d) => [d, 480]));
    const sick = [{ id: 's', userId: '', type: 'sick', dateFrom: '2026-09-07', dateTo: '2026-09-07', status: 'approved', portion: 1 }];
    const s = month({ targetMode: 'plan' }, () => '', org, { plannedMinutes: plan, absences: sick, entries: [...eachDay('2026-09-08', '2026-09-13')].map((d) => entry(d, '16:30')) });
    expect(s).toMatchObject({ overtimeMinutes: 480, balanceEndMinutes: 0, settlement: { paid50: 480 - s.overtime100Minutes, paid100: s.overtime100Minutes } });
    // a holiday that is worked: the hours above the normal day are paid, the rest stays
    const h = month({ targetMode: 'plan' }, () => '', org, { month: 10, now: '2026-11-05T08:00:00Z', plannedMinutes: Object.fromEntries([...eachDay('2026-10-26', '2026-10-30')].map((d) => [d, d === '2026-10-26' ? 600 : 480])), entries: [entry('2026-10-26', '18:30'), ...[...eachDay('2026-10-27', '2026-10-30')].map((d) => entry(d, '16:30'))] });
    expect(h).toMatchObject({ overtimeMinutes: 120, balanceEndMinutes: 480 });
  });

  it('the account starts within a week whose roster plans overtime: it is kept or paid like in a whole week', () => {
    const six = [...eachDay('2026-09-07', '2026-09-12')];
    const more = { plannedMinutes: Object.fromEntries(six.map((d) => [d, 480])), entries: six.map((d) => entry(d, '16:30')) };
    const [whole, partly] = ['2026-09-07', '2026-09-09'].map((trackingStart) => month({ targetMode: 'plan', trackingStart, overtimeRule: 'time' }, () => '', org, more));
    expect(partly.settlement).toEqual(whole.settlement);
    expect([whole.balanceEndMinutes, partly.balanceEndMinutes]).toEqual([720, 720]);
    expect(month({ targetMode: 'plan', trackingStart: '2026-09-09' }, () => '', org, more)).toMatchObject({ balanceEndMinutes: 0, settlement: { paid50: 480 } });
  });

  it('the clock tells the end of an agreed long day, not eight hours', () => {
    const days = month({ dailyPattern: { 1: 540, 2: 540, 3: 540, 4: 540, 5: 240 } }, () => '17:30').days;
    const agreed = days.find((d) => d.weekday === 1)!.agreedMinutes;
    expect(agreed).toBe(540);
    expect(days.find((d) => d.weekday === 5)).not.toHaveProperty('agreedMinutes');
    expect(liveHints(530, 30, org, false, undefined, agreed)).toEqual([]);
    expect(liveHints(550, 30, org, false, undefined, agreed)).toEqual([expect.stringContaining('9:00 h')]);
  });

  it('a week across the first month with the rule counts every hour of overtime once', () => {
    const long = { dailyPattern: { 1: 540, 2: 540, 3: 540, 4: 540, 5: 240 } };
    const entries = [...eachDay('2026-09-28', '2026-10-02')].map((d) => entry(d, '17:30'));
    const later = { ...DEFAULT_RULES, overtimeAccount: { ...rules, from: '2026-10' } };
    const [sept, oct] = [9, 10].map((m) => month(long, () => '', later, { month: m, now: '2026-11-05T08:00:00Z', entries }));
    expect([sept.overtimeMinutes, oct.overtimeMinutes]).toEqual([180, 120]);
  });

  it('extra hours have a rule of their own', () => {
    expect(month({ weeklyMinutes: 1200 }, () => '12:30').settlement).toMatchObject({ rule: 'pay', ruleExtra: 'time' });
  });

  it('a contract that becomes all-in within the month covers only its own days', () => {
    const allIn = { allIn: true, earlier: [{ until: '2026-09-15', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false }] };
    const before = month(allIn, () => '17:30');
    expect(before.settlement).toMatchObject({ rule: 'pay', paid50: 11 * 60, covered: 11 * 60 });
    expect(before.balanceEndMinutes).toBe(0);
    expect(month(allIn, () => '17:30', DEFAULT_RULES)).toMatchObject({ balanceEndMinutes: 22 * 60, allInOvertime: { ot50: 11 * 60, ot100: 0, extra: 0 } });
  });

  it('the account starts in the middle of a week: hours of its own days leave it, those before do not', () => {
    const entries = [...eachDay('2026-09-14', '2026-09-19')].map((d) => entry(d, '16:30'));
    const s = month({ trackingStart: '2026-09-16' }, () => '', org, { entries, absences: [{ id: 'u', userId: '', type: 'vacation', dateFrom: '2026-09-21', dateTo: '2026-09-30', status: 'approved', portion: 1 }] });
    expect(s.settlement).toMatchObject({ paid50: 8 * 60 });
    expect(s.balanceEndMinutes).toBe(0);
  });

  it('the account starts in the middle of the month', () => {
    const s = month({ trackingStart: '2026-09-15' }, () => '17:30');
    expect(s.settlement!.paid50).toBe(22 * 60);
    expect(s.balanceEndMinutes).toBe(0);
  });
});
