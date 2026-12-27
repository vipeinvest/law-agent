import { describe, expect, it } from 'vitest';
import { dateText, movedProbation, probationEnd, settledBy } from '@/domain/contract-dates';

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
  it('goes along with another first day, but only if it was reckoned from it', () => {
    expect(movedProbation('2027-01-31', '2027-01-01', '2027-01-11')).toBe('2027-02-10');
    expect(movedProbation('2027-01-20', '2027-01-01', '2027-01-11')).toBeNull();
    expect(movedProbation('2027-01-31', undefined, '2027-01-11')).toBeNull();
    expect(movedProbation('2027-01-31', '2027-01-01', '2027-01-01')).toBeNull();
  });
  it('is settled by a last day that is not after it', () => {
    expect([settledBy('2027-01-31', '2027-01-31'), settledBy('2027-01-31', '2027-02-01'), settledBy('2027-01-31', null)]).toEqual([true, false, false]);
  });
  it('says how long there is', () => {
    const x = { kind: 'probation' as const, label: null, due: '2027-01-31' };
    expect(dateText(x, '2027-01-19', '31.1.2027')).toBe('Probezeit endet am 31.1.2027 (in 12 Tagen)');
    expect(dateText(x, '2027-01-30', '31.1.2027')).toBe('Probezeit endet am 31.1.2027 (morgen)');
    expect(dateText(x, '2027-01-31', '31.1.2027')).toBe('Probezeit endet am 31.1.2027 (heute)');
    expect(dateText({ ...x, kind: 'fixed_term' }, '2027-02-01', '31.1.2027')).toBe('Befristung war am 31.1.2027 zu Ende');
    expect(dateText({ ...x, kind: 'other', label: 'Dienstwagen' }, '2027-02-01', '31.1.2027')).toBe('Dienstwagen: 31.1.2027, schon vorbei');
  });
});
