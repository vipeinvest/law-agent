import { describe, expect, it } from 'vitest';
import { fullPayWeeks, sickPayDays, sickPayEnds } from '@/domain/sick-pay';
import type { Employment } from '@/domain/types';

const emp = (startDate: string, more: Partial<Employment> = {}) => ({ weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], startDate, ...more }) as Employment & { startDate: string };
const none = () => false;
const count = (days: Map<string, string>) => ['full', 'half', 'none'].map((p) => [...days.values()].filter((x) => x === p).length);

describe('continued pay during sick leave', () => {
  it('six, eight, ten and twelve weeks by completed years of service', () => {
    const weeks = (date: string) => fullPayWeeks('2000-03-01', date);
    expect(['2001-02-28', '2001-03-01', '2015-02-28', '2015-03-01', '2025-02-28', '2025-03-01'].map(weeks)).toEqual([6, 8, 8, 10, 10, 12]);
  });
  it('full pay, then four weeks at half, then none', () => {
    expect(count(sickPayDays(emp('2026-01-05'), [{ from: '2026-02-02', to: '2026-05-01' }], none))).toEqual([30, 20, 15]);
  });
  it('adds up the sick leaves of a working year, and begins anew with the next one, also in the middle of one', () => {
    const days = sickPayDays(emp('2025-06-01'), [{ from: '2026-01-05', to: '2026-01-30' }, { from: '2026-04-06', to: '2026-06-12' }], none);
    expect([days.get('2026-04-17'), days.get('2026-04-20'), days.get('2026-05-15'), days.get('2026-05-18'), days.get('2026-05-29'), days.get('2026-06-01')]).toEqual(['full', 'half', 'half', 'none', 'none', 'full']);
  });
  it('counts the work days of the contract, no holidays, and no day twice', () => {
    const three = sickPayDays(emp('2026-01-05', { workDays: [1, 2, 3] }), [{ from: '2026-02-02', to: '2026-03-15' }, { from: '2026-03-10', to: '2026-03-22' }], none);
    expect(count(three)).toEqual([18, 3, 0]);
    expect(count(sickPayDays(emp('2026-01-05'), [{ from: '2026-02-02', to: '2026-03-16' }], (d) => d === '2026-02-04'))).toEqual([30, 0, 0]);
  });
  it('a holiday on a Sunday is a day like any other for who works on Sundays', () => {
    const days = sickPayDays(emp('2026-01-05', { workDays: [3, 4, 5, 6, 7] }), [{ from: '2026-10-28', to: '2026-11-03' }], (d) => d === '2026-11-01');
    expect([...days.keys()]).toContain('2026-11-01');
  });
  it('half a day is half a day', () => {
    expect(count(sickPayDays(emp('2026-01-05'), [{ from: '2026-02-02', to: '2026-02-06', half: true }, { from: '2026-02-09', to: '2026-03-26' }], none))).toEqual([33, 6, 0]);
  });
  it('says from when on it would be half and none', () => {
    const e = emp('2024-03-01');
    const ill = { from: '2026-05-04', to: '2026-05-31' };
    expect(sickPayEnds(e, [{ from: '2026-03-02', to: '2026-03-13' }], ill, '2026-05-20', none)).toEqual({ half: '2026-06-15', none: '2026-07-13' });
    // the working year ends before
    expect(sickPayEnds(e, [], { from: '2026-02-02', to: '2026-02-20' }, '2026-02-10', none)).toEqual({ half: null, none: null });
  });
});
