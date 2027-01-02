import { describe, expect, it } from 'vitest';
import { todayState, type TodayInput, shiftAtHand } from '@/domain/today';

const workday = { targetMinutes: 480, creditMinutes: 0, timeCompMinutes: 0 };
const free = { targetMinutes: 0, creditMinutes: 0, timeCompMinutes: 0 };
const early = { start: '07:00', end: '15:30' };
const state = (x: Partial<TodayInput>) => todayState({ now: '09:00', day: workday, usesClock: true, shifts: [], clock: null, entries: [], ...x });

it('a shift that has begun without clock or booking is missing, after a quarter of an hour', () => {
  expect(state({ now: '07:14', shifts: [early] })).toEqual({ state: 'expected', shift: early });
  expect(state({ now: '07:15', shifts: [early] })).toEqual({ state: 'late', shift: early });
  expect(state({ now: '20:00', shifts: [early] }).state).toBe('late');
  expect(state({ shifts: [early], day: free }).state).toBe('late'); // planned on a day off
});

it('clock and bookings count for the shift', () => {
  expect(state({ shifts: [early], clock: { startedAt: '', onBreak: false } }).state).toBe('working');
  expect(state({ now: '16:00', shifts: [early], entries: [{ end: '15:20' }] }).state).toBe('done');
  expect(state({ now: '16:00', shifts: [early], entries: [{ end: null }] }).state).toBe('done');
});

it('people who do not use the clock are not reported as missing', () => {
  const later = { usesClock: false, shifts: [early] };
  expect(state(later)).toEqual({ state: 'planned', shift: early });
  expect(state({ ...later, now: '16:00' })).toEqual({ state: 'open', shift: early });
  expect(state({ ...later, now: '23:30', shifts: [{ start: '22:00', end: '06:00' }] }).state).toBe('planned');
  expect(state({ ...later, now: '16:00', entries: [{ end: '15:30' }] }).state).toBe('done');
});

it('with two shifts the second one counts on its own', () => {
  const evening = { start: '17:00', end: '21:00' };
  const day = { shifts: [early, evening], entries: [{ end: '15:30' }] };
  expect(state({ ...day, now: '16:00' })).toEqual({ state: 'expected', shift: evening });
  expect(state({ ...day, now: '17:30' })).toEqual({ state: 'late', shift: evening });
});

it('nobody who is away is reported as missing', () => {
  const sick = { ...workday, creditMinutes: 480, absences: [{ type: 'sick' as const, portion: 1 }] };
  expect(state({ shifts: [early], day: sick }).state).toBe('away');
  expect(state({ shifts: [early], day: { ...workday, creditMinutes: 480, absenceType: 'vacation', absencePortion: 1 } }).state).toBe('away');
  expect(state({ shifts: [early], requested: { type: 'vacation', halfDay: false } }).state).toBe('away');
  expect(state({ shifts: [early], day: { ...workday, creditMinutes: 240, absences: [{ type: 'vacation', portion: 0.5 }] } }).state).toBe('open');
  expect(state({ shifts: [early], requested: { type: 'vacation', halfDay: true } }).state).toBe('open');
  expect(state({ day: sick, entries: [{ end: '08:30' }] }).state).toBe('done'); // came in although away
});

it('without a plan a work day is open and a day off is off', () => {
  expect(state({}).state).toBe('open');
  expect(state({ day: free }).state).toBe('off');
  expect(state({ day: { ...workday, creditMinutes: 480 } }).state).toBe('off'); // public holiday
  expect(state({ day: undefined }).state).toBe('off');
});

describe('the shift that a clock started now is for', () => {
  const shift = (name: string, endAt: string, absent = false) => ({ name, endAt: `2026-11-${endAt}:00.000Z`, absent });
  const night = shift('night', '10T05:00');
  const [morning, evening] = [shift('morning', '10T11:00'), shift('evening', '10T20:00')];
  const at = (time: string, before = [night], today = [morning, evening]) => shiftAtHand(before, today, `2026-11-10T${time}:00.000Z`)?.name;
  it('is the running one or the next, with two a day the second once the first is over', () => {
    expect([at('04:00'), at('05:00'), at('10:59'), at('11:00'), at('19:00')]).toEqual(['night', 'morning', 'morning', 'evening', 'evening']);
  });
  it('is the last one of the day when all are over, and none without a plan for today', () => {
    expect([at('21:00'), at('21:00', [night], []), at('04:00', [], [])]).toEqual(['evening', undefined, undefined]);
  });
  it('is never one that does not take place', () => {
    expect([at('08:00', [], [shift('away', '10T11:00', true), evening]), at('08:00', [], [shift('away', '10T11:00', true)])]).toEqual(['evening', undefined]);
  });
});
