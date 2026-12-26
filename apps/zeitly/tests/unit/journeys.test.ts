import { describe, expect, it } from 'vitest';
import { journeyDays, journeySchema, journeyWorth, lastDay, overlap, sharedDays, USUAL, type JourneyInput } from '@/domain/journeys';

const TZ = 'Europe/Vienna';
const J = (from: string, to: string, more: Partial<JourneyInput> = {}): JourneyInput => {
  const [fromDate, fromTime] = from.split(' ');
  const [toDate, toTime] = to.split(' ');
  return { fromDate, fromTime, toDate, toTime, destination: 'Linz', country: null, purpose: 'Kunde', nights: 0, meals: {}, ...more };
};
const days = (j: JourneyInput, more = {}) => journeyDays(j, { ...USUAL, ...more }, TZ).map((d) => [d.date.slice(8), d.twelfths, d.amount]);

describe('daily allowance', () => {
  it('counts a twelfth for every hour begun once the journey takes more than three hours', () => {
    expect(days(J('2026-03-02 08:00', '2026-03-02 11:00'))).toEqual([]);
    expect(days(J('2026-03-02 08:00', '2026-03-02 11:01'))).toEqual([['02', 4, 10]]);
    expect(days(J('2026-03-02 08:00', '2026-03-02 13:30'))).toEqual([['02', 6, 15]]);
    expect(days(J('2026-03-02 08:00', '2026-03-02 19:00'))).toEqual([['02', 11, 27.5]]);
    expect(days(J('2026-03-02 05:00', '2026-03-02 23:00'))).toEqual([['02', 12, 30]]);
    expect(days(J('2026-03-02 08:00', '2026-03-02 10:00'), { minHours: 0 })).toEqual([['02', 2, 5]]);
  });

  it('begins a new day at midnight or 24 hours after leaving', () => {
    const j = J('2026-03-02 18:00', '2026-03-04 20:00');
    expect(days(j)).toEqual([['02', 6, 15], ['03', 12, 30], ['04', 12, 30]]);
    expect(days(j, { by: 'hours' })).toEqual([['02', 12, 30], ['03', 12, 30], ['04', 2, 5]]);
  });

  it('takes meals off the day they were eaten on, never more than that day is worth', () => {
    const j = J('2026-03-02 18:00', '2026-03-04 08:00', { meals: { '2026-03-02': 2, '2026-03-03': 1 } });
    expect(days(j)).toEqual([['02', 6, 0], ['03', 12, 15], ['04', 8, 20]]);
    // by 24 hours nothing begins on the last day: its meals belong to the day before
    expect(days({ ...j, meals: { '2026-03-04': 1 } }, { by: 'hours' })).toEqual([['02', 12, 30], ['03', 12, 15]]);
  });

  it('by 24 hours a meal belongs to the part in which it was eaten', () => {
    const j = J('2026-03-02 18:00', '2026-03-04 20:00');
    const at = (meals: Record<string, number>, more: object = {}) => days({ ...j, ...more, meals }, { by: 'hours' }).map((d) => d[2]);
    expect(at({ '2026-03-04': 1 })).toEqual([30, 15, 5]); // lunch, before the third part began at 18:00
    expect(at({ '2026-03-04': 2 })).toEqual([30, 15, 0]);
    expect(at({ '2026-03-02': 1 })).toEqual([15, 30, 5]); // dinner: there was no lunch any more
    expect(at({ '2026-03-04': 1 }, { fromTime: '08:00' })).toEqual([30, 30, 15]);
  });

  it('knows that a night can have 23 or 25 hours', () => {
    // 24 hours are 24 hours: the second part begins an hour earlier or later by the clock
    expect(days(J('2026-10-24 12:00', '2026-10-25 11:30'), { by: 'hours' })).toEqual([['24', 12, 30], ['25', 1, 2.5]]);
    expect(days(J('2026-03-28 12:00', '2026-03-29 12:30'), { by: 'hours' })).toEqual([['28', 12, 30]]);
    expect(days(J('2026-03-28 22:00', '2026-03-29 04:00'))).toEqual([['28', 2, 5], ['29', 3, 7.5]]);
    expect(days(J('2026-10-24 22:00', '2026-10-25 04:00'))).toEqual([['24', 2, 5], ['25', 5, 12.5]]);
    expect(days(J('2026-03-28 23:30', '2026-03-29 03:30'))).toEqual([]); // three hours, not four
  });

  it('rounds each day to whole cents', () => {
    expect(days(J('2026-03-02 08:00', '2026-03-02 13:00'), { day: 26.4 })).toEqual([['02', 5, 11]]);
    expect(days(J('2026-03-02 08:00', '2026-03-02 13:00'), { day: 33.33 })).toEqual([['02', 5, 13.89]]);
  });
});

describe('a journey', () => {
  it('is worth its days and nights; abroad the office decides', () => {
    const j = J('2026-03-02 08:00', '2026-03-04 20:00', { nights: 2 });
    expect(journeyWorth(j, USUAL, TZ)).toEqual({ day: 90, night: 34 });
    expect(journeyWorth({ ...j, country: 'Italien' }, USUAL, TZ)).toBeNull();
  });

  it('overlaps only when both take place at the same time', () => {
    const j = J('2026-03-02 08:00', '2026-03-02 12:00');
    expect(overlap(j, J('2026-03-02 12:00', '2026-03-02 18:00'))).toBe(false);
    expect(overlap(j, J('2026-03-02 11:59', '2026-03-02 18:00'))).toBe(true);
    expect([...sharedDays([{ ...j, refused: null }, { ...J('2026-03-02 12:00', '2026-03-03 18:00'), refused: null }, { ...J('2026-03-03 19:00', '2026-03-03 23:00'), refused: 'nein' }])]).toEqual(['2026-03-02']);
  });

  it('that ends at midnight ends on the day before', () => {
    expect(lastDay(J('2026-03-30 08:00', '2026-04-01 00:00'))).toBe('2026-03-31');
    expect(lastDay(J('2026-03-30 08:00', '2026-04-01 00:01'))).toBe('2026-04-01');
    expect(sharedDays([{ ...J('2026-03-30 08:00', '2026-04-01 00:00'), refused: null }, { ...J('2026-04-01 00:00', '2026-04-02 18:00'), refused: null }]).size).toBe(0);
  });

  it('needs times and days that exist', () => {
    const j = J('2026-03-02 08:00', '2026-03-02 12:00');
    for (const more of [{ fromTime: '24:00' }, { toDate: '2026-02-30' }, { destination: ' ' }, { purpose: '' }, { nights: -1 }, { meals: { '2026-03-02': 3 } }, { meals: { morgen: 1 } }]) expect(journeySchema.safeParse({ ...j, ...more }).success, JSON.stringify(more)).toBe(false);
    expect(journeySchema.parse({ ...j, country: ' ' }).country).toBeNull();
  });
});
