import { describe, expect, it } from 'vitest';
import { groupsInWeek, inTurn, type WeekShift } from '@/domain/shift-turn';

/** Early, late and night in turn: one week is planned, and every group moves on by one shift from week to week. */
const day = (n: number) => `2027-02-0${n}`;
const week = (userId: string, start: string, end: string, days = [1, 2, 3, 4, 5]): WeekShift[] => days.map((n) => ({ userId, date: day(n), start, end }));
const PLAN = [...week('josef', '06:00', '14:00'), ...week('milan', '06:00', '14:00'), ...week('emre', '14:00', '22:00'), ...week('anna', '14:00', '22:00'), ...week('bela', '22:00', '06:00'), ...week('karin', '22:00', '06:00'), ...week('peter', '07:00', '16:00')];
const shown = (shifts: WeekShift[]) => groupsInWeek(shifts).map((g) => [g.start, g.end, g.people.join(), g.follows, g.night]);

describe('the groups of a week', () => {
  it('are people with the same shifts, and those that take over from each other are in turn', () => {
    expect(shown(PLAN)).toEqual([
      ['06:00', '14:00', 'josef,milan', true, false],
      ['07:00', '16:00', 'peter', false, false],
      ['14:00', '22:00', 'emre,anna', true, false],
      ['22:00', '06:00', 'bela,karin', true, true],
    ]);
  });
  it('have somebody who was away for a day, and a shorter Friday', () => {
    const plan = [...week('a', '06:00', '14:00', [1, 2, 3, 4]), ...week('a', '06:00', '12:00', [5]), ...week('b', '06:00', '14:00', [1, 3]), ...week('b', '06:00', '12:00', [5]), ...week('c', '14:00', '22:00', [1, 2, 3, 4]), ...week('c', '12:00', '18:00', [5])];
    expect(shown(plan)).toEqual([['06:00', '14:00', 'a,b', true, false], ['14:00', '22:00', 'c', true, false]]);
    // the whole week goes on, not the one with the gaps
    expect(inTurn(groupsInWeek(plan), 1)).toEqual({ a: 'c', b: 'c', c: 'a' });
  });
  it('are none for somebody with early and late shifts in one week', () => {
    expect(shown([...week('a', '06:00', '14:00', [1, 2]), ...week('a', '14:00', '22:00', [3, 4]), ...week('b', '06:00', '14:00')])).toEqual([['06:00', '14:00', 'b', false, false]]);
  });
});

describe('who takes whose shifts', () => {
  const groups = groupsInWeek(PLAN).filter((g) => g.follows);
  it('moves on by one shift a week, each to the place of one person', () => {
    expect(inTurn(groups, 1)).toEqual({ josef: 'emre', milan: 'anna', emre: 'bela', anna: 'karin', bela: 'josef', karin: 'milan' });
    expect(inTurn(groups, 2)).toMatchObject({ josef: 'bela', emre: 'josef', bela: 'emre' });
    expect(inTurn(groups, 3)).toMatchObject({ josef: 'josef', emre: 'emre' });
    expect(inTurn(groups, 1, { back: true })).toMatchObject({ josef: 'bela', emre: 'josef', bela: 'emre' });
  });
  it('without the night some only change between early and late', () => {
    const noNight = new Set(['milan', 'karin']);
    expect([1, 2, 3].map((n) => inTurn(groups, n, { noNight }).milan)).toEqual(['anna', 'milan', 'anna']);
    // planned for the night now: early first, like the others of the group
    expect([1, 2, 3].map((n) => inTurn(groups, n, { noNight }).karin)).toEqual(['milan', 'anna', 'milan']);
    expect([1, 2].map((n) => inTurn(groups, n, { noNight, back: true }).karin)).toEqual(['anna', 'milan']);
  });
  it('groups of different sizes share the places there are', () => {
    const g = groupsInWeek([...week('a', '06:00', '14:00'), ...week('b', '06:00', '14:00'), ...week('c', '06:00', '14:00'), ...week('d', '14:00', '22:00')]);
    expect(inTurn(g, 1)).toEqual({ a: 'd', b: 'd', c: 'd', d: 'a' });
  });
  it('is nobody with a single group', () => expect(inTurn(groups.slice(0, 1), 1)).toEqual({}));
});
