import { describe, expect, it } from 'vitest';
import { DEFAULT_OVERTIME, overtimeRulesFor, settle, type OvertimePart, type OvertimeRules } from '@/domain/settlement';
import { evaluatePeriod, liveHints } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';
import { quarterHours } from '@/domain/extra-hours';
import { addDays, eachDay, isoWeekday, localDateTimeToInstant } from '@/domain/time';
import { balanceToDate } from '@/domain/workday';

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
    // also where overtime is only reported
    expect(month(long, () => '', DEFAULT_RULES, { entries: [...eachDay('2026-09-07', '2026-09-11')].map((d) => ({ ...entry(d, days(d)), breakMinutes: isoWeekday(d) === 5 ? 0 : 30 })) })).toMatchObject({ overtimeMinutes: 0 });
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
    // 48 h planned, 48 h worked and a day sick on top, which counts for the week: 16 h beyond 40, half of them planned
    expect(s).toMatchObject({ overtimeMinutes: 960, balanceEndMinutes: 0, settlement: { paid50: 960 - s.overtime100Minutes, paid100: s.overtime100Minutes } });
    // a holiday that is worked: the hours above the normal day are paid, the rest stays
    const h = month({ targetMode: 'plan' }, () => '', org, { month: 10, now: '2026-11-05T08:00:00Z', plannedMinutes: Object.fromEntries([...eachDay('2026-10-26', '2026-10-30')].map((d) => [d, d === '2026-10-26' ? 600 : 480])), entries: [entry('2026-10-26', '18:30'), ...[...eachDay('2026-10-27', '2026-10-30')].map((d) => entry(d, '16:30'))] });
    expect(h).toMatchObject({ overtimeMinutes: 120, balanceEndMinutes: 480 });
  });

  describe('part-time work by a roster', () => {
    const end = (minutes: number) => `${String(8 + Math.floor((minutes + 30) / 60)).padStart(2, '0')}:${String((minutes + 30) % 60).padStart(2, '0')}`;
    /** 20 h a week by contract; shifts of a week from this Monday on. */
    const roster = (weeks: Record<string, number[]>, more: { emp?: Partial<Employment>; r?: OrgRules; worked?: Record<string, number>; absences?: object[]; extraWeeks?: boolean } = {}) => {
      const plan = Object.fromEntries(Object.entries(weeks).flatMap(([monday, shifts]) => shifts.map((m, i) => [addDays(monday, i), m] as const)).filter(([, m]) => m));
      const done = { ...plan, ...more.worked };
      return month({ weeklyMinutes: 1200, targetMode: 'plan', ...more.emp }, () => '', more.r ?? org, { plannedMinutes: plan, absences: more.absences ?? [], extraWeeks: more.extraWeeks, entries: Object.entries(done).filter(([, m]) => m).map(([d, m]) => entry(d, end(m))) });
    };
    const kept = { extra: 'time' as const };
    const org2: OrgRules = { ...DEFAULT_RULES, overtimeAccount: { ...rules, ...kept } };

    it('hours planned beyond the contract are extra hours and reach the account', () => {
      const s = roster({ '2026-09-07': [480, 480, 480, 240] }, { r: org2 });
      expect(s).toMatchObject({ mehrarbeitMinutes: 480, overtimeMinutes: 0, balanceEndMinutes: 480, settlement: { keptExtra: 480 } });
      const paid = roster({ '2026-09-07': [480, 480, 480, 240] }, { r: { ...org2, overtimeAccount: { ...org2.overtimeAccount!, extra: 'pay' } } });
      expect(paid).toMatchObject({ mehrarbeitMinutes: 480, balanceEndMinutes: 0, settlement: { paidExtra: 480 } });
      // long days bring overtime as well, and every hour stands in one of the two
      expect(roster({ '2026-09-07': [600, 600, 480] }, { r: org2 })).toMatchObject({ workedMinutes: 1680, overtimeMinutes: 240, mehrarbeitMinutes: 240 });
      // up to full time, beyond it is overtime
      expect(roster({ '2026-09-07': [480, 480, 480, 480, 480, 480] }, { r: org2 })).toMatchObject({ mehrarbeitMinutes: 1200, overtimeMinutes: 480 });
    });
    it('a short and a long week of the same month even out, a short one alone costs nothing', () => {
      expect(roster({ '2026-09-07': [480, 480, 480], '2026-09-14': [480, 480] }, { r: org2 })).toMatchObject({ mehrarbeitMinutes: 0, balanceEndMinutes: 0 });
      expect(roster({ '2026-09-07': [480, 480, 480, 240], '2026-09-14': [480, 480] }, { r: org2 })).toMatchObject({ mehrarbeitMinutes: 240, balanceEndMinutes: 240 });
      expect(roster({ '2026-09-14': [480, 480] }, { r: org2 })).toMatchObject({ mehrarbeitMinutes: 0, balanceEndMinutes: 0 });
    });
    it('more than the roster asked for counts from the contract on, and stays in the account in full', () => {
      expect(roster({ '2026-09-07': [480, 480, 0] }, { r: org2, worked: { '2026-09-09': 480 } })).toMatchObject({ mehrarbeitMinutes: 240, balanceEndMinutes: 480 });
    });
    it('sick days bring what was planned, and days without a shift never more than the contract', () => {
      const sick = (from: string, to: string) => [{ id: 's', userId: '', type: 'sick', dateFrom: from, dateTo: to, status: 'approved', portion: 1 }];
      const day = roster({ '2026-09-07': [480, 480, 480, 240] }, { r: org2, worked: { '2026-09-09': 0 }, absences: sick('2026-09-09', '2026-09-09') });
      expect(day).toMatchObject({ mehrarbeitMinutes: 480, balanceEndMinutes: 480 });
      expect(roster({ '2026-09-07': [480, 480] }, { r: org2, absences: sick('2026-09-09', '2026-09-13') })).toMatchObject({ mehrarbeitMinutes: 0, balanceEndMinutes: 0 });
    });
    it('the quarter sees them until a shorter week makes up for them', () => {
      const open = (weeks: Record<string, number[]>) => quarterHours(roster(weeks, { r: org2, extraWeeks: true }).extraWeeks!, '2026-10-01');
      expect(open({ '2026-09-07': [480, 480, 480, 240] })).toEqual({ extra: 480, open: 480, planned: 0 });
      expect(open({ '2026-09-07': [480, 480, 480, 240], '2026-09-14': [480, 480] })).toEqual({ extra: 240, open: 240, planned: 0 });
    });
    describe('paid hours', () => {
      const pay: OrgRules = { ...DEFAULT_RULES, overtimeAccount: { ...rules, extra: 'pay' } };
      const mondays = ['2026-09-07', '2026-09-14', '2026-09-21'];
      const inHours = (weeks: number[][]) => weeks.map((w) => w.map((h) => h * 60));
      /** Planned and worked hours of three weeks, day by day. */
      const three = (planned: number[][], worked: number[][] = planned, more: { emp?: Partial<Employment>; r?: OrgRules } = {}) => {
        const by = (weeks: number[][]) => Object.fromEntries(inHours(weeks).map((w, i) => [mondays[i], w]));
        const days = Object.fromEntries(inHours(worked).flatMap((w, i) => [0, 1, 2, 3, 4, 5, 6].map((d) => [addDays(mondays[i], d), w[d] ?? 0])));
        return roster(by(planned), { r: pay, worked: days, ...more });
      };
      const [w28, w20, w12] = [[8, 8, 8, 4], [8, 8, 4], [8, 4]];

      it('a longer week that was not worked in full still evens out a shorter one, whichever comes first', () => {
        for (const [p, w] of [[[w28, w28, w12], [w20, w28, w12]], [[w28, w28, w12], [w28, w20, w12]], [[w12, w28, w28], [w12, w20, w28]]]) expect(three(p, w)).toMatchObject({ mehrarbeitMinutes: 0, balanceEndMinutes: 0 });
      });
      it('a week planned short and worked in full evens out nothing', () => {
        expect(three([w28, w12], [w28, w20])).toMatchObject({ mehrarbeitMinutes: 480, balanceEndMinutes: 0, settlement: { paidExtra: 480 } });
        expect(three([w28, w12], [w28, [8, 8]])).toMatchObject({ mehrarbeitMinutes: 240, balanceEndMinutes: 0 });
      });
      it('every hour stands in the account or on the payslip, for any roster and whatever was worked', () => {
        let seed = 7;
        const random = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
        const week = () => Array.from({ length: 5 }, () => [0, 0, 4, 6, 8][random(5)]);
        const sum = (weeks: number[][]) => weeks.flat().reduce((n, h) => n + h * 60, 0);
        for (let i = 0; i < 300; i++) {
          const planned = [week(), week(), week()].map((w) => (w.some(Boolean) ? w : [4]));
          const worked = planned.map((w) => [0, 1, 2, 3, 4].map((d) => (random(4) ? (w[d] ?? 0) : [0, 4, 8][random(3)])));
          const s = three(planned, worked);
          // nobody owes more than the contract or than what the roster asked for
          expect(s.balanceEndMinutes + s.mehrarbeitMinutes, JSON.stringify([planned, worked])).toBe(sum(worked) - Math.min(sum(planned), 3600));
          const turned = three([planned[2], planned[0], planned[1]], [worked[2], worked[0], worked[1]]);
          expect([turned.balanceEndMinutes, turned.mehrarbeitMinutes], JSON.stringify([planned, worked])).toEqual([s.balanceEndMinutes, s.mehrarbeitMinutes]);
        }
      });
      it('overtime that was planned but not worked is no debt', () => {
        const six = [[8, 8, 8, 8, 8, 8]];
        expect(three(six, [[8, 8, 8, 8, 8]], { emp: { weeklyMinutes: 2400 } })).toMatchObject({ overtimeMinutes: 0, balanceEndMinutes: 0 });
        expect(three(six, [[8, 8, 8, 8, 8, 4]], { emp: { weeklyMinutes: 2400 } })).toMatchObject({ overtimeMinutes: 240, balanceEndMinutes: 0, settlement: { paid50: 240 } });
        expect(three(six, [[8, 8, 8, 8, 8]])).toMatchObject({ mehrarbeitMinutes: 1200, balanceEndMinutes: 0 });
      });
      it('without a rule planned overtime stays in the account like any other', () => {
        const six = [[8, 8, 8, 8, 8, 8]];
        const r = DEFAULT_RULES;
        expect(three(six, six, { r, emp: { weeklyMinutes: 2400 } })).toMatchObject({ overtimeMinutes: 480, balanceEndMinutes: 480 });
        expect(three(six, six, { r })).toMatchObject({ overtimeMinutes: 480, mehrarbeitMinutes: 1200, balanceEndMinutes: 1680 });
      });
      it('long days or weeks bring nothing without a rule while the month stays within the contract', () => {
        const full = { r: DEFAULT_RULES, emp: { weeklyMinutes: 2400 } };
        for (const week of [[10, 10, 10, 10], [9, 9, 9, 9, 4]]) expect(three([week, week, week], undefined, full)).toMatchObject({ balanceEndMinutes: 0 });
        expect(three([[10, 10, 10]], undefined, { ...full, emp: { weeklyMinutes: 1800 } })).toMatchObject({ balanceEndMinutes: 0 });
        expect(three([[10, 10, 2]], undefined, { r: DEFAULT_RULES })).toMatchObject({ balanceEndMinutes: 120 });
        // a long and a short week even out in a plain time account, whichever comes first
        const [long, short] = [[8, 8, 8, 8, 8, 8], [8, 8, 8, 8]];
        for (const weeks of [[long, short], [short, long]]) expect(three(weeks, undefined, full)).toMatchObject({ balanceEndMinutes: 0 });
        expect(three([long, short], [[8, 8, 8, 8, 8], short], full)).toMatchObject({ balanceEndMinutes: -480 });
      });
      it('planned overtime is settled for itself and makes up for no short week', () => {
        const [long, short] = [[8, 8, 8, 8, 8, 8], [8, 8, 8, 8]];
        const emp = { weeklyMinutes: 2400 };
        expect(three([long, short], undefined, { emp })).toMatchObject({ balanceEndMinutes: 0, settlement: { paid50: 480 } });
        expect(three([long, short], [[8, 8, 8, 8, 8], short], { emp })).toMatchObject({ overtimeMinutes: 0, balanceEndMinutes: 0 });
        // an hour of overtime that was left out costs nothing, also in a week with fewer hours beyond the contract than overtime
        expect(three([[4, 9, 8, 0, 12]], [[4, 8, 8, 0, 12]], { emp: { weeklyMinutes: 1800 } })).toMatchObject({ overtimeMinutes: 240, balanceEndMinutes: 0 });
      });
      it('the account starts within a week: extra hours that made up for no short week leave it when they are paid', () => {
        const plan = { '2026-09-12': 480, '2026-09-13': 480, '2026-09-14': 480, '2026-09-15': 240 };
        const worked = { ...plan, '2026-09-15': 480, '2026-09-16': 240 };
        for (const trackingStart of ['2026-09-12', undefined]) {
          const s = month({ weeklyMinutes: 1200, targetMode: 'plan', startDate: '2026-09-12', trackingStart }, () => '', pay, { plannedMinutes: plan, entries: Object.entries(worked).map(([d, m]) => entry(d, end(m))) });
          expect(s, String(trackingStart)).toMatchObject({ mehrarbeitMinutes: 480, balanceEndMinutes: 0, settlement: { paidExtra: 480 } });
        }
      });
      it('while the week is running nobody owes more than the contract so far, and extra shifts count once', () => {
        const series = (planned: number[], worked: number[]) => {
          const by = (hours: number[]) => Object.fromEntries(hours.map((h, i) => [addDays('2026-09-14', i), h * 60] as const).filter(([, m]) => m));
          return [1, 2, 3, 4, 5, 6, 7].map((n) => {
            const day = addDays('2026-09-14', n);
            const s = month({ weeklyMinutes: 1200, targetMode: 'plan' }, () => '', pay, { now: `${day}T05:00:00Z`, plannedMinutes: by(planned), entries: Object.entries(by(worked)).filter(([d]) => d < day).map(([d, m]) => entry(d, end(m))) });
            return (balanceToDate(s, day) + (s.settlement?.balance ?? 0)) / 60;
          });
        };
        expect(series([8, 8, 8, 8, 8], [8, 0, 8, 8, 8])).toEqual([0, -8, -4, 0, 0, 0, 0]);
        expect(series([8, 0, 6, 6, 0, 6], [8, 0, 6, 6, 8, 6])).toEqual([0, 0, 0, 0, 0, 0, 0]);
      });
      it('without a rule the account of yesterday knows the weeks that evened out', () => {
        const by = { '2026-09-07': [480, 480, 480, 480], '2026-09-14': [600, 480, 480, 480, 480] };
        const plan = Object.fromEntries(Object.entries(by).flatMap(([monday, m]) => m.map((x, i) => [addDays(monday, i), x] as const)));
        const s = month({ weeklyMinutes: 2400, targetMode: 'plan' }, () => '', DEFAULT_RULES, { now: '2026-09-23T05:00:00Z', plannedMinutes: plan, entries: Object.entries(plan).map(([d, m]) => entry(d, end(m))) });
        expect(balanceToDate(s, '2026-09-23')).toBe(0);
        expect(s.balanceEndMinutes).toBe(0);
      });
      it('a last day within a week: the same before and after its Sunday', () => {
        for (const now of ['2026-09-30T18:00:00Z', '2026-10-01T08:00:00Z', '2026-10-08T08:00:00Z']) {
          const plan = { '2026-09-28': 480, '2026-09-29': 480, '2026-09-30': 480 };
          const s = month({ weeklyMinutes: 1200, targetMode: 'plan', endDate: '2026-09-30' }, () => '', pay, { now, plannedMinutes: plan, entries: Object.keys(plan).map((d) => entry(d, '16:30')) });
          expect(s, now).toMatchObject({ mehrarbeitMinutes: 720, balanceEndMinutes: 0, settlement: { paidExtra: 720 } });
        }
      });
      it('while the week is running, the account holds what was worked beyond the contract until yesterday', () => {
        const plan = Object.fromEntries([...eachDay('2026-09-07', '2026-09-10')].map((d, i) => [d, i < 3 ? 480 : 240]));
        const at = (day: string, last: string, extra: 'pay' | 'time' = 'pay') => {
          const s = month({ weeklyMinutes: 1200, targetMode: 'plan' }, () => '', { ...pay, overtimeAccount: { ...rules, extra } }, { now: `${day}T08:00:00Z`, plannedMinutes: plan, entries: [...eachDay('2026-09-07', last)].map((d) => entry(d, end(plan[d]))) });
          return balanceToDate(s, day) + (s.settlement?.balance ?? 0);
        };
        expect([at('2026-09-09', '2026-09-08'), at('2026-09-10', '2026-09-09'), at('2026-09-11', '2026-09-10'), at('2026-09-14', '2026-09-10')]).toEqual([0, 0, 0, 0]);
        expect([at('2026-09-09', '2026-09-08', 'time'), at('2026-09-10', '2026-09-09', 'time'), at('2026-09-11', '2026-09-10', 'time'), at('2026-09-14', '2026-09-10', 'time')]).toEqual([0, 240, 480, 480]);
      });
      it('somebody who starts at the weekend has as many days of the contract as there are left in that week', () => {
        const plan = { '2026-09-05': 480, '2026-09-06': 480 };
        const s = month({ weeklyMinutes: 1200, targetMode: 'plan', startDate: '2026-09-05' }, () => '', pay, { plannedMinutes: plan, entries: Object.keys(plan).map((d) => entry(d, '16:30')) });
        // 20 h on five days are 4 h a day
        expect(s).toMatchObject({ mehrarbeitMinutes: 480, balanceEndMinutes: 0 });
        // with the hours that the contract has for two days there is nothing beyond it
        const full = month({ weeklyMinutes: 2400, targetMode: 'plan', startDate: '2026-09-05' }, () => '', pay, { plannedMinutes: plan, entries: Object.keys(plan).map((d) => entry(d, '16:30')) });
        expect(full).toMatchObject({ mehrarbeitMinutes: 0, overtimeMinutes: 0, balanceEndMinutes: 0 });
      });
      it('unpaid leave on a holiday or a day off sick is no unpaid day', () => {
        const plan = { '2026-10-26': 480, '2026-10-28': 480, '2026-10-29': 240 };
        const worked = ['2026-10-28', '2026-10-29'].map((d) => entry(d, end(plan[d as keyof typeof plan])));
        const leave = [{ id: 'l', userId: '', type: 'unpaid', dateFrom: '2026-10-26', dateTo: '2026-10-26', status: 'approved', portion: 1 }];
        for (const absences of [[], leave]) expect(month({ weeklyMinutes: 1200, targetMode: 'plan' }, () => '', pay, { month: 11, now: '2026-12-05T08:00:00Z', plannedMinutes: plan, entries: worked, absences })).toMatchObject({ mehrarbeitMinutes: 0, balanceEndMinutes: 0 });
      });
    });
    it('full time by a roster is as before', () => {
      expect(roster({ '2026-09-07': [480, 480, 480, 480] }, { emp: { weeklyMinutes: 2400 }, r: org2 })).toMatchObject({ mehrarbeitMinutes: 0, balanceEndMinutes: 0 });
    });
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
    const long = { workDays: [1, 2, 3, 4] };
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
