import { describe, expect, it } from 'vitest';
import { dateHints, dateText, leadOf, probationEnd, reckonedFrom, settledBy } from '@/domain/contract-dates';

describe('days in a contract', () => {
  it('a trial period of a month ends the day before the same date', () => {
    expect(probationEnd('2027-01-01', '1m')).toBe('2027-01-31');
    expect(probationEnd('2027-03-15', '1m')).toBe('2027-04-14');
    expect(probationEnd('2026-12-15', '1m')).toBe('2027-01-14');
    expect(probationEnd('2027-09-01', '3m')).toBe('2027-11-30');
    expect(probationEnd('2027-03-01', '14d')).toBe('2027-03-14');
  });
  it('and rather a day too early where the month is shorter', () => {
    expect(probationEnd('2027-01-31', '1m')).toBe('2027-02-27');
    expect(probationEnd('2028-01-30', '1m')).toBe('2028-02-28');
    expect(probationEnd('2027-11-30', '3m')).toBe('2028-02-28');
  });
  it('knows whether it was counted from the first day', () => {
    expect([reckonedFrom('2027-01-01', '2027-01-31'), reckonedFrom('2027-01-01', '2027-01-14'), reckonedFrom('2027-01-01', '2027-01-20'), reckonedFrom(null, '2027-01-31')]).toEqual(['1m', '14d', null, null]);
    expect([leadOf('probation', '14d'), leadOf('probation', '1m'), leadOf('fixed_term')]).toEqual([5, 14, 42]);
  });
  it('is settled by a last day that is not after it or is over, unless it is something else', () => {
    const x = { kind: 'probation' as const, due: '2027-01-31' };
    const settled = (endDate: string | null, today = '2027-01-10') => settledBy(x, endDate, today);
    expect([settled('2027-01-31'), settled('2027-02-01'), settled('2027-02-01', '2027-02-02'), settled(null)]).toEqual([true, false, true, false]);
    expect(settledBy({ ...x, kind: 'other' }, '2027-01-01', '2027-01-10')).toBe(false);
  });
  it('says how long there is', () => {
    const x = { kind: 'probation' as const, label: null, due: '2027-01-31' };
    expect(dateText(x, '2027-01-19', '31.1.2027')).toBe('Probezeit endet am 31.1.2027 (in 12 Tagen)');
    expect(dateText(x, '2027-01-30', '31.1.2027')).toBe('Probezeit endet am 31.1.2027 (morgen)');
    expect(dateText(x, '2027-01-31', '31.1.2027')).toBe('Probezeit endet am 31.1.2027 (heute)');
    expect(dateText({ ...x, kind: 'fixed_term' }, '2027-02-01', '31.1.2027')).toBe('Befristung war am 31.1.2027 zu Ende');
    expect(dateText({ ...x, kind: 'other', label: 'Dienstwagen' }, '2027-02-01', '31.1.2027')).toBe('Dienstwagen: 31.1.2027, schon vorbei');
    expect(dateHints([x], '2027-01-31')).toHaveLength(1);
    expect(dateHints([x], '2027-02-01')).toEqual([]);
  });
});
