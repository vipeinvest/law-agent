import { describe, expect, it } from 'vitest';
import { applyAction, clockSeconds, IDLE, replay, toClock, plannedStop } from '@/lib/clock';

const T = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 1, h, m)).toISOString();
const server = { running: true, startedAt: T(8), onBreak: false, breakStartedAt: null, breakMinutes: 0, type: 'work' as const, location: 'office' as const, projectId: null, note: null, elapsedMinutes: 0, asOf: T(8) };

describe('clock on the device', () => {
  it('replays waiting actions on top of the last known state', () => {
    const c = replay(IDLE, [
      { action: 'start', at: T(8), location: 'remote', type: 'travel', projectId: 'p1', note: 'Tour' },
      { action: 'break_start', at: T(12) },
      { action: 'break_end', at: T(12, 30) },
      { action: 'update', location: 'field', note: null },
    ]);
    expect(c).toEqual({ running: true, startedAt: T(8), breakStartedAt: null, breakMinutes: 30, type: 'travel', location: 'field', projectId: 'p1', note: null });
    expect(clockSeconds(c, new Date(T(16)).getTime())).toEqual({ worked: 7.5 * 3600, currentBreak: 0, breaks: 1800 });
    expect(replay(c, [{ action: 'stop', at: T(16) }]).running).toBe(false);
  });
  it('a running break does not count as work, before and after a reload', () => {
    const now = new Date(T(12, 20)).getTime();
    const tapped = applyAction(toClock(server), { action: 'break_start', at: T(12) });
    expect(clockSeconds(tapped, now)).toEqual({ worked: 4 * 3600, currentBreak: 1200, breaks: 1200 });
    // the server counts the running break into breakMinutes at the time of its answer
    const loaded = toClock({ ...server, onBreak: true, breakStartedAt: T(12), breakMinutes: 25, asOf: T(12, 10) });
    expect(loaded.breakMinutes).toBe(15);
    expect(clockSeconds(loaded, now)).toEqual({ worked: 4 * 3600 - 900, currentBreak: 1200, breaks: 2100 });
    expect(applyAction(loaded, { action: 'break_end', at: T(12, 30) }).breakMinutes).toBe(45);
  });
  it('ignores what the server would refuse', () => {
    expect(applyAction(IDLE, { action: 'stop', at: T(9) })).toEqual(IDLE);
    expect(applyAction(IDLE, { action: 'break_start', at: T(9) })).toEqual(IDLE);
    expect(applyAction(toClock(server), { action: 'start', at: T(9) }).startedAt).toBe(T(8));
    // tapped for a clock that has ended meanwhile
    expect(applyAction(toClock(server), { action: 'stop', at: T(9), startedAt: T(6) }).running).toBe(true);
    expect(applyAction(toClock(server), { action: 'stop', at: T(9), startedAt: T(8) }).running).toBe(false);
  });
  it('a change of project in the middle of the day starts a new clock on the full minute', () => {
    const before = { ...toClock(server), projectId: 'a', note: 'Verteiler', breakMinutes: 30, breakStartedAt: T(10, 50) };
    const at = new Date(new Date(T(11)).getTime() + 40_000).toISOString();
    expect(applyAction(before, { action: 'switch', at, projectId: 'b', note: 'Verteiler', startedAt: T(8) })).toEqual({ ...before, startedAt: T(11), projectId: 'b', note: 'Verteiler', breakMinutes: 0, breakStartedAt: null });
    expect(applyAction(before, { action: 'switch', at, projectId: 'b' }).note).toBeNull();
    // begun later on another device: it goes on with the new clock
    expect(applyAction({ ...before, breakStartedAt: T(12) }, { action: 'switch', at, projectId: 'b' }).breakStartedAt).toBe(T(12));
    // nothing was worked yet: only the details change
    expect(applyAction(before, { action: 'switch', at: new Date(new Date(T(8)).getTime() + 50_000).toISOString(), type: 'travel' })).toEqual({ ...before, type: 'travel' });
    expect(applyAction(before, { action: 'switch', at, projectId: 'b', startedAt: T(6) })).toBe(before);
  });
  it('a discarded clock is gone', () => {
    expect(applyAction(toClock(server), { action: 'discard', at: T(9), startedAt: T(8) }).running).toBe(false);
  });
});

describe('plannedStop', () => {
  const tz = 'Europe/Vienna';
  const shift = (date: string, start: string, end: string, breakMinutes = 30) => ({ date, start, end, breakMinutes });
  const now = new Date('2026-10-07T07:00:00Z').getTime();
  it('suggests the end of the shift nearest to the start, also past midnight', () => {
    const shifts = [shift('2026-10-06', '08:00', '12:00', 0), shift('2026-10-06', '17:00', '01:00'), shift('2026-10-05', '08:00', '16:00')];
    expect(plannedStop(shifts, '2026-10-06T05:55:00Z', tz, [], now)).toEqual({ end: '12:00', breakMinutes: 0 });
    expect(plannedStop(shifts, '2026-10-06T15:10:00Z', tz, [], now)).toEqual({ end: '01:00', breakMinutes: 30 });
  });
  it('counts what was already taken when the shift was booked in parts', () => {
    const day = [shift('2026-10-06', '08:00', '16:30')];
    const part = (from: string, to: string, breakMinutes: number) => ({ startAt: `2026-10-06T${from}:00Z`, endAt: `2026-10-06T${to}:00Z`, breakMinutes });
    // change of project at 12:45, the break is in the first part
    expect(plannedStop(day, '2026-10-06T10:45:00Z', tz, [part('06:00', '10:45', 30)], now)).toEqual({ end: '16:30', breakMinutes: 0 });
    // clocked out for ten minutes, 20 are left
    expect(plannedStop(day, '2026-10-06T10:10:00Z', tz, [part('06:00', '10:00', 0)], now)).toEqual({ end: '16:30', breakMinutes: 20 });
    // the part that began earlier decides which shift it is
    expect(plannedStop([shift('2026-10-06', '08:00', '16:00'), shift('2026-10-06', '14:00', '20:00')], '2026-10-06T11:30:00Z', tz, [part('06:00', '11:30', 0)], now)?.end).toBe('16:00');
    // after midnight the shift belongs to the day before
    expect(plannedStop([shift('2026-10-06', '20:00', '04:00')], '2026-10-06T23:00:00Z', tz, [part('18:00', '23:00', 0)], now)).toEqual({ end: '04:00', breakMinutes: 30 });
  });
  it('offers no end that cannot be booked for this clock', () => {
    expect(plannedStop([shift('2026-10-06', '18:00', '02:00')], '2026-10-06T05:00:00Z', tz, [], now)).toBeNull();
    expect(plannedStop([shift('2026-10-06', '22:00', '06:00')], '2026-10-06T03:00:00Z', tz, [], now)).toBeNull();
  });
  it('has nothing to say without a shift, for one that is over before the clock started or is not over yet', () => {
    expect(plannedStop([], '2026-10-06T06:00:00Z', tz, [], now)).toBeNull();
    expect(plannedStop([shift('2026-10-06', '08:00', '12:00')], '2026-10-06T11:00:00Z', tz, [], now)).toBeNull();
    expect(plannedStop([shift('2026-10-06', '20:00', '10:00')], '2026-10-06T18:00:00Z', tz, [], now)).toBeNull();
  });
});
