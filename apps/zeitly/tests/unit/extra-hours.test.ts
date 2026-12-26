import { describe, expect, it } from 'vitest';
import { quarterHours } from '@/domain/extra-hours';

const week = (date: string, balance: number, extra = 0, more: { overtime?: number; timeOff?: number } = {}) => ({ extra, overtime: more.overtime ?? 0, days: [{ date, balance, timeOff: more.timeOff ?? 0 }] });

describe('extra hours of part-time work in a quarter', () => {
  const long = week('2026-10-05', 120, 120);
  it('stay open until shorter days make up for them', () => {
    expect(quarterHours([long], '2026-11-01')).toEqual({ extra: 120, open: 120, planned: 0 });
    expect(quarterHours([long, week('2026-11-03', -60)], '2026-12-01')).toEqual({ extra: 120, open: 60, planned: 0 });
    expect(quarterHours([long, week('2026-11-03', -240)], '2026-12-01').open).toBe(0);
  });
  it('time off still to come is shown apart, never more than is open', () => {
    const off = week('2026-12-10', -240, 0, { timeOff: 240 });
    expect(quarterHours([long, off], '2026-11-01')).toEqual({ extra: 120, open: 120, planned: 120 });
    expect(quarterHours([long, off], '2027-01-01')).toEqual({ extra: 120, open: 0, planned: 0 });
  });
  it('overtime has a surcharge of its own', () => {
    expect(quarterHours([week('2026-10-05', 360, 60, { overtime: 300 })], '2026-11-01').open).toBe(60);
  });
});
