import { describe, expect, it } from 'vitest';
import { weekOfDays } from '@/domain/today';
import { targetHint } from '@/lib/format';

describe('what is said about the target of a day', () => {
  it('a day off does not read as if the hours were still to be worked', () => {
    expect(targetHint({ targetMinutes: 576, creditMinutes: 0 })).toBe('Soll 9:36 h');
    expect(targetHint({ targetMinutes: 576, creditMinutes: 576, holidayName: 'Neujahr' })).toBe('Neujahr: 9:36 h gutgeschrieben');
    expect(targetHint({ targetMinutes: 480, creditMinutes: 480, absenceType: 'vacation', absencePortion: 1 })).toBe('Urlaub: 8:00 h gutgeschrieben');
    expect(targetHint({ targetMinutes: 480, creditMinutes: 480, holidayName: 'Heiliger Abend', absenceType: 'vacation', absencePortion: 0.5 })).toBe('Heiliger Abend + Urlaub (½): 8:00 h gutgeschrieben');
  });
  it('half a day off leaves the rest', () => {
    expect(targetHint({ targetMinutes: 480, creditMinutes: 240, absenceType: 'vacation', absencePortion: 0.5 })).toBe('Soll 8:00 h, davon 4:00 h gutgeschrieben');
  });
  it('without hours on the day there is nothing to credit', () => {
    expect(targetHint({ targetMinutes: 0, creditMinutes: 0, holidayName: 'Neujahr' })).toBe('Soll 0:00 h');
  });
});

it('a week over the turn of the month has all of its days', () => {
  const day = (date: string, workedMinutes: number, creditMinutes = 0) => ({ date, workedMinutes, creditMinutes, targetMinutes: 480 });
  const december = [day('2026-12-27', 90), day('2026-12-30', 480), day('2026-12-31', 300)];
  const january = [day('2027-01-01', 0, 480), day('2027-01-04', 600)];
  expect(weekOfDays([...december, ...january], '2027-01-01')).toEqual({ workedMinutes: 780, targetMinutes: 1440, creditMinutes: 480 });
});
