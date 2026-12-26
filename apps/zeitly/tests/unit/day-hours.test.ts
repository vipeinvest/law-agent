import { describe, expect, it } from 'vitest';
import { describeContract, sameContract } from '@/domain/contract';
import { describeDayHours, firstDayTexts, fitsWeek, readDays, restOfWeek, usualDayHours } from '@/domain/day-hours';
import { DEFAULT_EMPLOYMENT } from '@/domain/types';
import { assertDayHours } from '@/lib/employment-schema';

const WEEK = [1, 2, 3, 4, 5];
const TRADE = { 1: 510, 2: 510, 3: 510, 4: 510, 5: 270 };

describe('hours of each weekday', () => {
  it('starts with a short Friday in a full week and with equal days otherwise, always as long as the week', () => {
    expect(firstDayTexts(WEEK, 2310)).toEqual({ 1: '8,5', 2: '8,5', 3: '8,5', 4: '8,5', 5: '4,5' });
    expect(firstDayTexts(WEEK, 2400)).toMatchObject({ 1: '9', 5: '4' });
    expect(firstDayTexts([1, 3], 1200)).toEqual({ 1: '10', 3: '10' });
    for (const [days, minutes] of [[WEEK, 2310], [WEEK, 1500], [[2, 4, 6], 1000], [[1, 2, 3, 4], 2310], [[1, 2, 3, 4, 5, 6, 7], 1234]] as const) expect(readDays([...days], firstDayTexts([...days], minutes)).sum, `${days} ${minutes}`).toBe(minutes);
    expect(firstDayTexts(WEEK, null)).toEqual({ 1: '', 2: '', 3: '', 4: '', 5: '' });
  });
  it('reads the fields, names the day that is missing and what is left for the last one', () => {
    const typed = { 1: '8:30', 2: '8,5', 3: '8,5', 4: '8,5', 5: '' };
    expect(readDays(WEEK, typed)).toMatchObject({ sum: null, wrong: 5 });
    expect(restOfWeek(WEEK, typed, 2310)).toBe(270);
    expect(restOfWeek(WEEK, { ...typed, 3: 'x' }, 2310)).toBeNull();
    expect(restOfWeek(WEEK, typed, 1200)).toBeNull();
    expect(readDays(WEEK, { ...typed, 5: '13' }).wrong).toBe(5);
    expect(readDays(WEEK, { ...typed, 5: '4,5' })).toEqual({ hours: TRADE, sum: 2310, wrong: null });
  });
  it('apply to people with the usual week only', () => {
    const rules = { defaultDayHours: TRADE };
    expect(usualDayHours(rules, { weeklyMinutes: 2310, workDays: WEEK })).toEqual(TRADE);
    expect(usualDayHours(rules, { weeklyMinutes: 1200, workDays: WEEK })).toBeUndefined();
    expect(usualDayHours(rules, { weeklyMinutes: 2040, workDays: [1, 2, 3, 4] })).toBeUndefined();
    expect(usualDayHours(rules, { weeklyMinutes: 2310, workDays: WEEK, targetMode: 'plan' })).toBeUndefined();
    expect(usualDayHours({}, { weeklyMinutes: 2310, workDays: WEEK })).toBeUndefined();
  });
  it('are part of the contract in words, and have to make up the week', () => {
    expect(describeDayHours(WEEK, TRADE)).toBe('Mo–Do 8:30, Fr 4:30');
    expect(describeDayHours([1, 2, 4], { 1: 480, 2: 480, 4: 300 })).toBe('Mo, Di 8:00, Do 5:00');
    const emp = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2310, dailyPattern: TRADE };
    expect(describeContract(emp)).toBe('38:30 h, Mo–Do 8:30, Fr 4:30');
    expect(fitsWeek(WEEK, 2310, TRADE)).toBe(true);
    const refused = /ergeben zusammen nicht/;
    expect(() => assertDayHours(emp)).not.toThrow();
    expect(() => assertDayHours({ ...emp, weeklyMinutes: 2400 })).toThrow(refused);
    // a roster has hours of its own, and what was stored before is no reason to refuse other changes
    expect(() => assertDayHours({ ...emp, weeklyMinutes: 2400, targetMode: 'plan' })).not.toThrow();
    const stored = { ...emp, weeklyMinutes: 2400 };
    expect(() => assertDayHours({ ...stored, allIn: true }, stored)).not.toThrow();
    expect(() => assertDayHours({ ...stored, weeklyMinutes: 2430 }, stored)).toThrow(refused);
    expect(() => assertDayHours(stored, { ...stored, targetMode: 'plan' })).toThrow(refused);
  });

  it('that make no difference are the same contract', () => {
    const emp = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: 2310, dailyPattern: TRADE };
    expect(sameContract(emp, { ...emp, dailyPattern: { ...TRADE, 6: 0 } })).toBe(true);
    expect(sameContract(emp, { ...emp, dailyPattern: undefined })).toBe(false);
    expect(sameContract({ ...emp, targetMode: 'plan' }, { ...emp, targetMode: 'plan', dailyPattern: undefined })).toBe(true);
  });
});
