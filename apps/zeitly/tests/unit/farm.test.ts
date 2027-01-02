import { describe, expect, it } from 'vitest';
import { inPeak, peakText, readPeakDay, rulesOn, isSeason, forFarm } from '@/domain/farm';
import { evaluatePeriod, liveHints } from '@/domain/rules';
import { localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type OrgRules, type TimeEntry } from '@/domain/types';

const at = (date: string, from: string, to: string, breakMinutes = 60): TimeEntry => ({ id: date, userId: 'u1', date, startAt: localDateTimeToInstant(date, from, 'Europe/Vienna'), endAt: localDateTimeToInstant(date, to, 'Europe/Vienna'), breakMinutes, durationMinutes: null, type: 'work', location: 'field', projectId: null, note: null, source: 'manual', status: 'open' });
const FARM: OrgRules = { ...DEFAULT_RULES, farm: { peaks: [{ from: '09-01', to: '10-15' }] } };
const found = (month: number, entries: TimeEntry[], rules = FARM) =>
  evaluatePeriod({ userId: 'u1', year: 2026, month, rules, employment: { ...DEFAULT_EMPLOYMENT, workDays: [1, 2, 3, 4, 5] }, entries, absences: [], balanceStartMinutes: 0, now: '2027-01-02T06:00:00.000Z' }).violations;
const limits = (...x: Parameters<typeof found>) => found(...x).filter((v) => /MAX/.test(v.code)).map((v) => [v.code, v.minutes, v.legalRef]);

describe('farms (Landarbeitsgesetz 2021)', () => {
  it('eleven hours a day, and twelve in a peak', () => {
    const long = (d: string) => [at(d, '06:00', '18:30')]; // 11:30 h
    expect(limits(7, long('2026-07-14'))).toEqual([['DAILY_MAX_EXCEEDED', 30, 'LAG 2021 § 160']]);
    expect(limits(9, long('2026-09-15'))).toEqual([]);
    expect(limits(9, [at('2026-09-15', '06:00', '19:30')])).toEqual([['DAILY_MAX_EXCEEDED', 30, 'LAG 2021 § 160']]);
    // everybody else as ever
    expect(limits(7, long('2026-07-14'), DEFAULT_RULES)).toEqual([]);
  });
  it('52 hours a week, and 60 in a week with a day of the peak', () => {
    const week = (monday: number, month: string) => [0, 1, 2, 3, 4].map((i) => at(`2026-${month}-${String(monday + i).padStart(2, '0')}`, '06:00', '18:00')); // 55 h
    expect(limits(7, week(13, '07'))).toEqual([['WEEKLY_MAX_EXCEEDED', 180, 'LAG 2021 § 160']]);
    expect(limits(9, week(14, '09'))).toEqual([]);
    expect(limits(10, week(12, '10'))).toEqual([]); // the peak ends on the Thursday
  });
  it('names no section of the law that does not apply there', () => {
    const refs = (rules: OrgRules) => found(7, [at('2026-07-12', '06:00', '18:30', 0), at('2026-07-13', '02:00', '14:30', 0)], rules).map((v) => v.legalRef);
    expect(refs(DEFAULT_RULES).some((r) => /^(AZG|ARG)/.test(r))).toBe(true);
    expect(refs(FARM).length).toBeGreaterThan(3);
    expect(refs(FARM).filter((r) => /AZG|ARG/.test(r))).toEqual([]);
  });
  it('a peak may go over New Year, and its last day counts', () => {
    const rules = { farm: { peaks: [{ from: '12-01', to: '01-10' }] } };
    expect(['2026-11-30', '2026-12-01', '2027-01-10', '2027-01-11'].map((d) => inPeak(rules, d))).toEqual([false, true, true, false]);
    expect(rulesOn(FARM, '2026-07-14')).toMatchObject({ maxDailyMinutes: 660, maxWeeklyMinutes: 3120 });
    // a company that allows less stays with that
    expect(rulesOn({ ...FARM, maxDailyMinutes: 600 }, '2026-07-14').maxDailyMinutes).toBe(600);
    expect(rulesOn(DEFAULT_RULES, '2026-07-14')).toBe(DEFAULT_RULES);
  });
  it('the clock tells when the eleven hours are near and over', () => {
    const july = rulesOn(FARM, '2026-07-14');
    expect(liveHints(640, 60, july, false).join()).toContain('Höchstgrenze von 11:00 h erreicht (LAG 2021 § 160)');
    expect(liveHints(670, 60, july, false).join()).toContain('Höchstgrenze von 11:00 h überschritten');
    expect(liveHints(670, 60, rulesOn(FARM, '2026-09-15'), false).join()).not.toContain('Höchstgrenze');
  });
  it('reads the days of a peak as they are written', () => {
    expect(['1.9.', '01.09', '15. 10.', '31.9.', '29.2.', 'Ernte', ''].map(readPeakDay)).toEqual(['09-01', '09-01', '10-15', null, '02-29', null, null]);
    expect(peakText('09-01')).toBe('1.9.');
  });
});

it('a season or a harvest in the heading ends the job, parental leave does not', () => {
  for (const t of ['Erntehelfer 2027', 'Saison bis', 'Weinlese', 'Personal Apfelernte', 'Lese 2027']) expect(isSeason(t), t).toBe(true);
  for (const t of ['Personalliste inkl. Elternteilzeit', 'Befristung Elternteilzeit', 'Leseförderung', '']) expect(isSeason(t), t).toBe(false);
});

it('texts cite no AZG or ARG for a farm', () => {
  const farm = { farm: { peaks: [] } };
  expect(forFarm(farm, 'Erlaubt sind 10 (AZG § 20a).')).toBe('Erlaubt sind 10.');
  expect(forFarm(farm, 'irgendwann in der Woche (ARG § 4).')).toBe('irgendwann in der Woche.');
  expect(forFarm(farm, 'vom AZG ausgenommen')).toBe('von den Höchstgrenzen ausgenommen');
  expect(forFarm({ farm: null }, 'Erlaubt sind 10 (AZG § 20a).')).toBe('Erlaubt sind 10 (AZG § 20a).');
});
