import { describe, expect, it } from 'vitest';
import { asksChristmas, holidayMap, lacksChristmas } from '@/domain/holidays';
import { evaluatePeriod } from '@/domain/rules';
import { localDateTimeToInstant } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type TimeEntry } from '@/domain/types';
import { changesSince, compactSummary } from '@/lib/snapshot';

const at = (time: string) => localDateTimeToInstant('2026-12-24', time, 'Europe/Vienna');
const worked: TimeEntry = { id: 'x', date: '2026-12-24', startAt: at('08:00'), endAt: at('14:00'), breakMinutes: 0, durationMinutes: null, type: 'work', location: 'office', note: null, projectId: null, source: 'web' } as unknown as TimeEntry;
const december = (free: number) => evaluatePeriod({ year: 2026, month: 12, rules: { ...DEFAULT_RULES, extraHolidays: { '12-24': free, '12-31': free } }, employment: { ...DEFAULT_EMPLOYMENT, startDate: '2026-01-01' }, absences: [], balanceStartMinutes: 0, trailing17wAverageMinutes: null, now: '2027-01-05T08:00:00Z', entries: [worked] } as unknown as Parameters<typeof evaluatePeriod>[0]);

describe('24 and 31 December', () => {
  it('are free as far as the company says, and named so', () => {
    const map = holidayMap([2026], { '12-24': 0.5, '12-31': 1 });
    expect(map.get('2026-12-24')).toEqual({ date: '2026-12-24', name: 'Heiliger Abend (halber Tag frei)', factor: 0.5, statutory: false });
    expect(map.get('2026-12-31')).toMatchObject({ name: 'Silvester', factor: 1 });
    expect(holidayMap([2026], { '12-24': 0, '12-31': 0 }).has('2026-12-24')).toBe(false);
  });
  it('are asked about until the company has answered, from mid November until December is closed', () => {
    const asks = (day: string, extra?: Record<string, number>) => asksChristmas(day, extra);
    expect(['2026-11-14', '2026-11-15', '2026-12-31', '2027-01-20', '2027-01-21'].map((d) => asks(d))).toEqual([false, true, true, true, false]);
    expect(asks('2026-12-10', { '12-24': 0, '12-31': 0 })).toBe(false); // ordinary working days is an answer as well
  });  it('are no public holidays: work on them is overtime, not holiday work', () => {
    expect(december(1)).toMatchObject({ holidayMinutes: 0, overtime100Minutes: 0 });
    expect(december(1).days.find((d) => d.date === '2026-12-24')).toMatchObject({ workedMinutes: 360, creditMinutes: 480 });
  });
  it('a month handed in while the name did not say "half" is unchanged, one with other days is not', () => {
    const now = december(0.5);
    const stored = compactSummary(now) as { days: Array<{ holiday: string | null }> };
    const before = { ...stored, records: 'r', days: stored.days.map((d) => ({ ...d, holiday: d.holiday?.replace(' (halber Tag frei)', '') ?? null })) };
    expect(before.days.map((d) => d.holiday)).toContain('Heiliger Abend');
    expect(changesSince(before, now, 'r')).toEqual({ records: false, figures: false });
    expect(changesSince(before, december(1), 'r')).toEqual({ records: false, figures: true });
  });
});

describe('a December that is closed', () => {
  it('needs the answer about 24 and 31 December, other months do not', () => {
    expect(lacksChristmas([11, 12], undefined)).toBe(true);
    expect(lacksChristmas([11, 1], undefined)).toBe(false);
    expect(lacksChristmas([12], {})).toBe(false); // ordinary days, somebody has said so
    expect(lacksChristmas([12], { '12-24': 0.5 })).toBe(false);
  });
});
