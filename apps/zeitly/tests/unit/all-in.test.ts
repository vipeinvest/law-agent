import { describe, expect, it } from 'vitest';
import { checkAllIn, termsIn, type AllInMonth, type PayTerms } from '@/domain/all-in';

/** 28,60 € for an hour, 42,90 € with 50 %; 1.000 € a month beyond the base. */
const terms: PayTerms[] = [{ from: '2026-01', pay: 5290, base: 4290, divider: 150 }];
const year = (hours: (month: number) => Partial<AllInMonth['hours']>, passed = 12, share: (month: number) => number = () => 1): AllInMonth[] =>
  Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, '0')}`, share: share(i + 1), past: i < passed ? 1 : 0, hours: { ot50: 0, ot100: 0, extra: 0, ...(i < passed ? hours(i + 1) : {}) } }));

describe('whether an all-in salary covers the overtime of a year', () => {
  it('holds the overtime with its surcharges against what is paid beyond the base', () => {
    // 20 hours a month at 50 %, two at 100 %, four extra hours: 858 + 114,40 + 143 = 1.115,40 € a month
    const c = checkAllIn(year(() => ({ ot50: 1200, ot100: 120, extra: 240 })), terms);
    expect(c).toMatchObject({ worth: 13384.8, room: 12000, over: true, free: 0, outlook: 0, missing: [] });
    expect(c.hours).toEqual({ ot50: 14400, ot100: 1440, extra: 2880 });
  });
  it('tells in a running year how much still fits in, and whether it will do', () => {
    const calm = checkAllIn(year(() => ({ ot50: 600 }), 6), terms); // 429 € a month
    expect(calm).toMatchObject({ worth: 2574, room: 12000, over: false, outlook: 0 });
    expect(calm.free).toBe(Math.floor(((12000 - 2574) / 42.9) * 60));
    const busy = checkAllIn(year(() => ({ ot50: 1800 }), 6), terms); // 1.287 € a month
    expect(busy).toMatchObject({ worth: 7722, outlook: 3444 });
  });
  it('a raise counts from its month on, for the overtime as well', () => {
    const raised = [...terms, { from: '2026-07', pay: 5400, base: 4500, divider: 150 }];
    expect(termsIn(raised, '2026-06')).toBe(raised[0]);
    expect(termsIn(raised, '2026-12')).toBe(raised[1]);
    expect(checkAllIn(year(() => ({ ot50: 60 })), raised)).toMatchObject({ room: 6 * 1000 + 6 * 900, worth: Math.round((6 * 42.9 + 6 * 45) * 100) / 100 });
    // the order in which they were entered does not matter
    expect(checkAllIn(year(() => ({ ot50: 60 })), [...raised].reverse()).room).toBe(11400);
  });
  it('only months with such a contract count, and each needs a salary', () => {
    const half = checkAllIn(year((m) => (m > 6 ? { ot50: 600 } : {}), 12, (m) => (m < 7 ? 0 : m === 7 ? 0.5 : 1)), terms);
    expect(half.room).toBe(5500);
    const late = checkAllIn(year(() => ({ ot50: 60 })), [{ ...terms[0], from: '2026-03' }]);
    expect(late.missing).toEqual(['2026-01', '2026-02']);
  });
});
