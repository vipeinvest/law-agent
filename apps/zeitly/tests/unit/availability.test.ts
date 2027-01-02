import { describe, expect, it } from 'vitest';
import { availabilityFor, availabilityOn, type Availability } from '@/domain/availability';
import { availabilityText } from '@/lib/format';

const a = (more: Partial<Availability>): Availability => ({ id: JSON.stringify(more), kind: 'no', weekday: null, from: null, to: null, start: null, end: null, ...more });
const shift = (date: string, start: string, end: string) => ({ date, start, end });
// 2027-02-01 is a Monday
const monday = a({ weekday: 1 });

describe('when an entry applies', () => {
  it('every week, within its limits', () => {
    expect(availabilityOn([monday], '2027-02-01')).toEqual([monday]);
    expect(availabilityOn([monday], '2027-02-02')).toEqual([]);
    const limited = a({ weekday: 1, from: '2027-02-08', to: '2027-02-15' });
    expect(['2027-02-01', '2027-02-08', '2027-02-15', '2027-02-22'].map((d) => availabilityOn([limited], d).length)).toEqual([0, 1, 1, 0]);
  });
  it('an entry for the very day goes before the weekly one', () => {
    const free = a({ kind: 'yes', from: '2027-02-01', to: '2027-02-01' });
    expect(availabilityOn([monday, free], '2027-02-01')).toEqual([free]);
    expect(availabilityOn([monday, free], '2027-02-08')).toEqual([monday]);
    // only for the hours it covers
    const morning = a({ kind: 'yes', from: '2027-02-01', to: '2027-02-01', end: '12:00' });
    expect(availabilityOn([monday, morning], '2027-02-01')).toEqual([morning, monday]);
  });
});

describe('a shift against the entries', () => {
  const evening = a({ weekday: 1, start: '17:00' });
  it('touching the hours counts, ending when they begin does not', () => {
    expect(availabilityFor([evening], shift('2027-02-01', '09:00', '17:00')).no).toEqual([]);
    expect(availabilityFor([evening], shift('2027-02-01', '09:00', '17:30')).no).toEqual([evening]);
  });
  it('a night shift reaches into the next day', () => {
    expect(availabilityFor([monday], shift('2027-01-31', '22:00', '06:00')).no).toEqual([monday]);
    expect(availabilityFor([monday], shift('2027-01-31', '14:00', '00:00')).no).toEqual([]);
    expect(availabilityFor([a({ weekday: 1, start: '08:00' })], shift('2027-01-31', '22:00', '06:00')).no).toEqual([]);
  });
  it('a wish has to cover the whole shift', () => {
    const wish = a({ kind: 'yes', weekday: 1, start: '08:00', end: '14:00' });
    expect(availabilityFor([wish], shift('2027-02-01', '08:00', '14:00')).yes).toEqual([wish]);
    expect(availabilityFor([wish], shift('2027-02-01', '08:00', '15:00')).yes).toEqual([]);
    const all = a({ kind: 'yes', weekday: 1 });
    expect(availabilityFor([all], shift('2027-02-01', '22:00', '06:00')).yes).toEqual([all]);
    // free on the day after says nothing about a shift that begins the day before
    expect(availabilityFor([all], shift('2027-01-31', '22:00', '06:00')).yes).toEqual([]);
  });
});

it('reads like a sentence', () => {
  expect(availabilityText(monday)).toBe('jeden Montag');
  expect(availabilityText(a({ weekday: 5, start: '14:00' }))).toBe('jeden Freitag ab 14:00');
  expect(availabilityText(a({ weekday: 5, end: '12:00', to: '2027-03-31' }))).toBe('jeden Freitag bis 12:00 (bis 31.3.2027)');
  expect(availabilityText(a({ from: '2027-02-01', to: '2027-02-01', start: '08:00', end: '12:00' }))).toBe('Mo, 1.2.2027 08:00–12:00');
  expect(availabilityText(a({ from: '2027-02-01', to: '2027-02-05' }))).toBe('1.2. bis 5.2.2027');
});
