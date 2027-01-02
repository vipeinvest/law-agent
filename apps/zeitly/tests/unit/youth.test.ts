import { describe, expect, it } from 'vitest';
import { evaluatePeriod, liveHints } from '@/domain/rules';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Absence, type Employment, type OrgRules, type TimeEntry } from '@/domain/types';
import { addDays, localDateTimeToInstant } from '@/domain/time';

/** Limits of the KJBG until the 18th birthday; March 2027 begins on a Monday and has Easter Monday on the 29th. */
const at = (date: string, time: string) => localDateTimeToInstant(date, time, 'Europe/Vienna');
let n = 0;
function work(date: string, from: string, to: string, breaks: Array<[string, string]> | number = [], more: Partial<TimeEntry> = {}): TimeEntry {
  const list = Array.isArray(breaks) ? breaks.map(([a, b]) => ({ start: at(date, a), end: at(date, b) })) : null;
  const minutes = list ? list.reduce((sum, b) => sum + (Date.parse(b.end) - Date.parse(b.start)) / 60000, 0) : (breaks as number);
  return { id: `e${++n}`, userId: 'u', date, startAt: at(date, from), endAt: at(to < from ? addDays(date, 1) : date, to), breakMinutes: minutes, breaks: list, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'manual', status: 'open', ...more };
}
const LUNCH: Array<[string, string]> = [['12:00', '12:30']];
function findings(entries: TimeEntry[], opts: { emp?: Partial<Employment>; rules?: Partial<OrgRules>; absences?: Absence[]; planned?: Record<string, number> } = {}): string[] {
  const s = evaluatePeriod({ userId: 'u', year: 2027, month: 3, rules: { ...DEFAULT_RULES, ...opts.rules }, employment: { ...DEFAULT_EMPLOYMENT, birthDate: '2010-01-15', ...opts.emp }, entries, absences: opts.absences ?? [], plannedMinutes: opts.planned, balanceStartMinutes: 0, now: '2027-05-01T08:00:00Z' });
  return s.violations.filter((v) => !['SUNDAY_WORK', 'HOLIDAY_WORK'].includes(v.code)).map((v) => `${v.date.slice(8)} ${v.code} ${v.severity}`);
}

describe('people under 18', () => {
  it('a normal day at eight hours has no findings', () => {
    expect(findings([work('2027-03-02', '08:00', '16:30', LUNCH)])).toEqual([]);
  });

  it('more than 8 hours are asked about, more than 9:30 never pass', () => {
    expect(findings([work('2027-03-02', '08:00', '17:15', LUNCH)])).toEqual(['02 YOUTH_DAILY warn']);
    expect(findings([work('2027-03-02', '07:00', '16:50', LUNCH)])).toEqual(['02 YOUTH_DAILY warn']);
    expect(findings([work('2027-03-02', '07:00', '17:15', LUNCH)])).toEqual(['02 YOUTH_DAILY error']);
    // the half hour before opening and after closing only from 16 on
    expect(findings([work('2027-03-02', '07:00', '16:50', LUNCH)], { emp: { birthDate: '2011-06-01' } })).toEqual(['02 YOUTH_DAILY error']);
    // longer days agreed in the contract for a short Friday are in order, up to 9 hours
    const pattern = { dailyPattern: { 1: 540, 2: 540, 3: 540, 4: 540, 5: 240 } };
    expect(findings([work('2027-03-02', '07:00', '16:30', LUNCH)], { emp: pattern })).toEqual([]);
    expect(findings([work('2027-03-05', '07:00', '16:30', LUNCH)], { emp: pattern })).toEqual(['05 YOUTH_DAILY warn']);
  });

  it('the break: half an hour in one piece after more than 4:30 hours, by the sixth hour', () => {
    expect(findings([work('2027-03-02', '08:00', '12:30')])).toEqual([]);
    expect(findings([work('2027-03-02', '08:00', '13:00')])).toEqual(['02 YOUTH_BREAK error']);
    expect(findings([work('2027-03-02', '08:00', '16:30', [['10:00', '10:15'], ['13:00', '13:15']])])).toEqual(['02 YOUTH_BREAK error']);
    expect(findings([work('2027-03-02', '08:00', '16:30', [['14:30', '15:00']])])).toEqual(['02 YOUTH_BREAK error']);
    // only its length is known, or it lies between two bookings
    expect(findings([work('2027-03-02', '08:00', '16:30', 30)])).toEqual([]);
    expect(findings([work('2027-03-02', '08:00', '12:00'), work('2027-03-02', '12:45', '16:00')])).toEqual([]);
    expect(findings([work('2027-03-02', '08:00', '16:00')], { rules: { fixedBreakAgreement: true } })).toEqual([]);
  });

  it('twelve hours of rest, fourteen under 15', () => {
    const days = [work('2027-03-02', '11:00', '19:30', [['14:00', '14:30']]), work('2027-03-03', '07:00', '11:00')];
    expect(findings(days)).toEqual(['03 YOUTH_REST error']);
    const longer = [work('2027-03-02', '10:00', '18:00', [['14:00', '14:30']]), work('2027-03-03', '07:00', '11:00')];
    expect(findings(longer)).toEqual([]);
    expect(findings(longer, { emp: { birthDate: '2012-09-01' } })).toEqual(['03 YOUTH_REST error']);
  });

  it('evenings and nights, with the exception for hotels and restaurants', () => {
    const evening = [work('2027-03-02', '17:00', '21:00')];
    expect(findings(evening)).toEqual(['02 YOUTH_NIGHT warn']);
    expect(findings(evening, { rules: { youthHospitality: true } })).toEqual([]);
    expect(findings(evening, { rules: { youthHospitality: true }, emp: { birthDate: '2011-06-01' } })).toEqual(['02 YOUTH_NIGHT warn']);
    expect(findings([work('2027-03-02', '19:00', '23:00')], { rules: { youthHospitality: true } })).toEqual([]);
    expect(findings([work('2027-03-02', '20:00', '23:30')], { rules: { youthHospitality: true } })).toEqual(['02 YOUTH_NIGHT error']);
    expect(findings([work('2027-03-02', '05:00', '09:00')])).toEqual(['02 YOUTH_NIGHT warn']);
  });

  it('in a company with shifts until 22:00 from 16 on, every other week', () => {
    const rules = { youthShifts: true };
    const late = (date: string, to = '22:00') => work(date, '14:00', to, [['17:00', '17:30']]);
    expect(findings([late('2027-03-02'), late('2027-03-03')], { rules })).toEqual([]);
    expect(findings([late('2027-03-02')], { rules, emp: { birthDate: '2011-06-01' } })).toEqual(['02 YOUTH_NIGHT warn']);
    expect(findings([late('2027-03-02', '22:30')], { rules })).toEqual(['02 YOUTH_NIGHT warn']);
    // the second week in a row is said once, and the one after an early week is in order
    expect(findings([late('2027-03-02'), late('2027-03-09'), late('2027-03-10')], { rules })).toEqual(['09 YOUTH_NIGHT warn']);
    expect(findings([late('2027-03-02'), work('2027-03-09', '06:00', '14:00', [['10:00', '10:30']]), late('2027-03-16')], { rules })).toEqual([]);
    // nothing changes on Sundays
    expect(findings([work('2027-03-07', '10:00', '14:00')], { rules }).filter((f) => f.includes('SUNDAY'))).toEqual(['07 YOUTH_SUNDAY warn']);
  });

  it('who learns the trade of a baker may start at 4:00 from 15 on, and nothing else', () => {
    const baker = { bakerApprentice: true };
    expect(findings([work('2027-03-02', '04:00', '08:00')], { emp: baker })).toEqual([]);
    expect(findings([work('2027-03-02', '04:00', '08:00')], { emp: { ...baker, birthDate: '2012-06-01' } })).toEqual(['02 YOUTH_NIGHT warn']);
    expect(findings([work('2027-03-02', '03:30', '07:30')], { emp: baker })).toEqual(['02 YOUTH_NIGHT error']);
    expect(findings([work('2027-03-02', '17:00', '21:00')], { emp: baker })).toEqual(['02 YOUTH_NIGHT warn']);
    expect(findings([work('2027-03-02', '17:00', '21:00')], { emp: baker, rules: { youthHospitality: true } })).toEqual([]);
  });

  it('Sundays and holidays', () => {
    const sundays = [work('2027-03-07', '10:00', '14:00'), work('2027-03-14', '10:00', '14:00'), work('2027-03-29', '10:00', '14:00')];
    expect(findings(sundays).filter((f) => f.includes('SUNDAY'))).toEqual(['07 YOUTH_SUNDAY warn', '14 YOUTH_SUNDAY warn', '29 YOUTH_SUNDAY warn']);
    expect(findings(sundays, { rules: { youthHospitality: true } })).toEqual(['14 YOUTH_SUNDAY warn']);
  });

  it('forty hours a week, the days at vocational school included', () => {
    const four = ['01', '02', '03', '04'].map((d) => work(`2027-03-${d}`, '08:00', '16:30', LUNCH));
    const school: Absence = { id: 'a', userId: 'u', dateFrom: '2027-03-05', dateTo: '2027-03-05', type: 'training', portion: 1, note: null, status: 'approved' };
    expect(findings(four, { absences: [school] })).toEqual([]);
    expect(findings([...four.slice(1), work('2027-03-01', '08:00', '17:00', LUNCH)], { absences: [school] })).toEqual(['01 YOUTH_DAILY warn', '07 YOUTH_WEEKLY warn']);
    const long = ['01', '02', '03', '04', '05', '06'].map((d) => work(`2027-03-${d}`, '08:00', '16:45', LUNCH));
    expect(findings(long)).toContain('07 YOUTH_WEEKLY error');
  });

  it('a day at school counts also where it is no working day', () => {
    const school: Absence = { id: 'a', userId: 'u', dateFrom: '2027-03-05', dateTo: '2027-03-05', type: 'training', portion: 1, note: null, status: 'approved' };
    const mondayToThursday = { workDays: [1, 2, 3, 4], weeklyMinutes: 2280 };
    const four = ['01', '02', '03', '04'].map((d) => work(`2027-03-${d}`, '08:00', '18:00', LUNCH));
    expect(findings(four, { emp: mondayToThursday, absences: [school] })).toContain('07 YOUTH_WEEKLY warn');
    expect(findings(four, { emp: mondayToThursday })).not.toContain('07 YOUTH_WEEKLY warn');
    // a whole week at school is the week of the contract, not more
    expect(findings([], { emp: mondayToThursday, absences: [{ ...school, dateFrom: '2027-03-01' }] })).toEqual([]);
    // with hours from the roster the day has no shift
    const plan = { targetMode: 'plan' as const };
    const planned = Object.fromEntries(['01', '02', '03', '04', '06'].map((d) => [`2027-03-${d}`, 480]));
    const five = Object.keys(planned).map((d) => work(d, '08:00', '16:30', LUNCH));
    expect(findings(five, { emp: plan, planned, absences: [school] })).toContain('07 YOUTH_WEEKLY warn');
    expect(findings(five, { emp: plan, planned })).not.toContain('07 YOUTH_WEEKLY warn');
  });

  it('a long day is not in order because it was planned that way', () => {
    expect(findings([work('2027-03-02', '08:00', '17:30', LUNCH)], { emp: { targetMode: 'plan' }, planned: { '2027-03-02': 540 } })).toEqual(['02 YOUTH_DAILY warn']);
  });

  it('travel is no break, also when it does not count as work', () => {
    const trip = [work('2027-03-02', '08:00', '12:00'), work('2027-03-02', '12:00', '13:00', [], { type: 'travel' }), work('2027-03-02', '13:00', '17:00')];
    expect(findings(trip, { rules: { travelCountsAsWork: false } })).toEqual(['02 YOUTH_BREAK error']);
  });

  it('six hours of work until the break, earlier breaks not counted', () => {
    expect(findings([work('2027-03-02', '08:00', '16:30', [['10:00', '10:15'], ['14:15', '14:45']])])).toEqual([]);
    expect(findings([work('2027-03-02', '08:00', '16:30', [['10:00', '10:15'], ['14:20', '14:50']])])).toEqual(['02 YOUTH_BREAK error']);
  });

  it('no figure for a rest between days without times', () => {
    const hours = (date: string) => work(date, '08:00', '12:00', [], { startAt: null, endAt: null, breaks: null, durationMinutes: 240 });
    expect(findings([hours('2027-03-05'), hours('2027-03-06'), hours('2027-03-08')])).toEqual(['07 YOUTH_WEEK_REST warn']);
  });

  it('two free days in a row with the Sunday; 43 hours only with a hint', () => {
    expect(findings([work('2027-03-06', '08:00', '12:00')])).toEqual([]); // Sunday and Monday are free
    const saturday = [work('2027-03-05', '08:00', '12:00'), work('2027-03-06', '08:00', '12:00')];
    expect(findings([...saturday, work('2027-03-08', '08:00', '12:00')])).toEqual(['07 YOUTH_WEEK_REST info']);
    expect(findings([...saturday, work('2027-03-08', '06:30', '10:00')])).toEqual(['07 YOUTH_WEEK_REST warn']);
    const all = ['01', '02', '03', '04', '05', '06', '07', '08'].map((d) => work(`2027-03-${d}`, '10:00', '14:00'));
    expect(findings(all, { rules: { youthHospitality: true } })).toEqual(['07 YOUTH_WEEK_REST warn']);
    // in hotels and restaurants any two days of the week will do
    expect(findings(all.filter((e) => !['02', '03'].includes(e.date.slice(8))), { rules: { youthHospitality: true } })).toEqual([]);
  });

  it('from the 18th birthday on the rules for adults apply', () => {
    const long = ['15', '16'].map((d) => work(`2027-03-${d}`, '08:00', '18:00', LUNCH));
    expect(findings(long, { emp: { birthDate: '2009-03-16' } })).toEqual(['15 YOUTH_DAILY warn']);
    expect(findings([work('2027-03-02', '08:00', '14:00')], { emp: { birthDate: '2009-03-02' } })).toEqual([]);
    expect(findings([work('2027-03-02', '08:00', '14:00')], { emp: { birthDate: null } })).toEqual([]);
  });

  it('in the week of the 18th birthday the days before it count', () => {
    const six = ['01', '02', '03', '04', '05', '06'].map((d) => work(`2027-03-${d}`, '08:00', '17:50', LUNCH));
    expect(findings(six, { emp: { birthDate: '2009-03-07' } })).toContain('07 YOUTH_WEEKLY error');
    expect(findings(six, { emp: { birthDate: '2009-03-05' } }).filter((f) => f.includes('YOUTH_WEEK'))).toEqual([]);
  });

  it('the clock reminds of the break earlier', () => {
    expect(liveHints(300, 0, DEFAULT_RULES, false, { longestBreakMinutes: 0 })).toEqual([expect.stringMatching(/^Pause fällig: Unter 18/)]);
    expect(liveHints(300, 0, DEFAULT_RULES, false)).toEqual([]);
    expect(liveHints(500, 30, DEFAULT_RULES, true, { longestBreakMinutes: 30 })).toEqual([expect.stringContaining('8:20 h gearbeitet')]);
    // two short ones are not enough, as in the month
    expect(liveHints(300, 30, DEFAULT_RULES, false, { longestBreakMinutes: 15 })).toHaveLength(1);
  });

  it('some hours of school on a free day count as such', () => {
    const school = (minutes: number): Absence => ({ id: 'a', userId: 'u', dateFrom: '2027-03-05', dateTo: '2027-03-05', type: 'training', portion: 0.5, minutes, note: null, status: 'approved' });
    // 9:20 h on each of four days, 37:20 h
    const four = ['01', '02', '03', '04'].map((d) => work(`2027-03-${d}`, '08:00', '17:50', LUNCH));
    const week = (minutes: number) => findings(four, { emp: { workDays: [1, 2, 3, 4], weeklyMinutes: 2280 }, absences: [school(minutes)] }).filter((f) => f.includes('WEEKLY'));
    expect([week(30), week(150), week(180)]).toEqual([[], [], ['07 YOUTH_WEEKLY warn']]);
  });
});
