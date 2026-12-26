import { describe, expect, it } from 'vitest';
import { sickLeaves, subsidyDays, workingYearStart } from '@/domain/sick-leave';
import { isoWeekday } from '@/domain/time';

const weekend = (d: string) => isoWeekday(d) > 5;
const note = (dateFrom: string, dateTo: string) => ({ dateFrom, dateTo });
const leaves = (...notes: Array<[string, string]>) => sickLeaves(notes.map((n) => note(...n)), weekend);

describe('sick leaves', () => {
  it('puts notes together that follow each other or overlap, in any order', () => {
    expect(leaves(['2026-03-05', '2026-03-10'], ['2026-03-02', '2026-03-04'], ['2026-03-03', '2026-03-03'])).toEqual([{ from: '2026-03-02', to: '2026-03-10', days: 9, gap: false }]);
  });
  it('a weekend in between is one sick leave to be checked, a work day is not', () => {
    expect(leaves(['2026-03-02', '2026-03-06'], ['2026-03-09', '2026-03-13'])).toEqual([{ from: '2026-03-02', to: '2026-03-13', days: 12, gap: true }]);
    expect(leaves(['2026-03-02', '2026-03-05'], ['2026-03-09', '2026-03-13']).map((l) => l.days)).toEqual([4, 5]);
  });
  it('somebody who is off for a week in between was not ill all the time', () => {
    expect(sickLeaves([note('2026-03-02', '2026-03-06'), note('2026-03-12', '2026-03-13')], () => true)).toHaveLength(2);
  });
});

describe('days of the subsidy', () => {
  const days = (start: string | null, ...notes: Array<[string, string]>) => subsidyDays(leaves(...notes).map((l) => ({ ...l, claim: 'open' as const })), start);
  it('counts from the 11th day', () => {
    expect(days(null, ['2026-03-02', '2026-03-11'])).toEqual([0]);
    expect(days(null, ['2026-03-02', '2026-03-12'])).toEqual([1]);
  });
  it('42 in a working year, over all sick leaves', () => {
    expect(days('2025-02-01', ['2026-03-01', '2026-04-09'], ['2026-06-01', '2026-07-10'], ['2026-09-01', '2026-09-30'])).toEqual([30, 12, 0]);
    // the last one is in the next working year
    expect(days('2025-08-15', ['2026-03-01', '2026-04-09'], ['2026-06-01', '2026-07-10'], ['2026-09-01', '2026-09-30'])).toEqual([30, 12, 20]);
  });
  it('one that goes on into the next working year gets days from both', () => {
    expect(days('2020-05-01', ['2026-03-01', '2026-07-31'])).toEqual([84]);
  });
  it('claimed days go first, a short one from its first day, and what is not claimed uses up none', () => {
    const [long, second, short] = leaves(['2026-01-12', '2026-02-20'], ['2026-04-01', '2026-05-10'], ['2026-07-01', '2026-07-06']);
    const of = (...claims: Array<'claimed' | 'open' | null>) => subsidyDays([long, second, short].map((l, i) => ({ ...l, claim: claims[i] })), null);
    expect(of('open', 'open', 'open')).toEqual([30, 12, 0]);
    expect(of('open', 'claimed', 'claimed')).toEqual([6, 30, 6]);
    expect(of(null, 'open', null)).toEqual([12, 30, 0]);
  });
  it('knows the working year', () => {
    expect(workingYearStart('2020-02-29', '2026-03-01')).toBe('2026-03-01');
    expect(workingYearStart('2020-05-10', '2026-05-09')).toBe('2025-05-10');
    expect(workingYearStart('2020-05-10', '2026-05-10')).toBe('2026-05-10');
    expect(workingYearStart(null, '2026-05-10')).toBe('2026-01-01');
  });
});
