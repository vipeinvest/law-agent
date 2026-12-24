import { describe, expect, it } from 'vitest';
import { applyAction, clockSeconds, IDLE, replay, toClock } from '@/lib/clock';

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
  it('a discarded clock is gone', () => {
    expect(applyAction(toClock(server), { action: 'discard', at: T(9), startedAt: T(8) }).running).toBe(false);
  });
});
