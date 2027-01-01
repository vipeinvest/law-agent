import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { materialOf, MOST_POINTS, slipSchema, strokePath, totalOf } from '@/domain/work-slip';

describe('work slip', () => {
  it('draws a signature as lines, and a tap as a dot', () => {
    expect(strokePath([[1, 2, 3, 4, 5, 6], [9, 9]])).toBe('M1 2L3 4L5 6M9 9l0.5 0');
    expect(strokePath([])).toBe('');
  });
  it('reads the material line by line', () => {
    expect(materialOf(' 1 Siphon \n\n2 Ventile\r\n ')).toEqual(['1 Siphon', '2 Ventile']);
    expect(totalOf([{ label: 'Arbeit', minutes: 90 }, { label: 'Fahrt', minutes: 30 }])).toBe(120);
  });
  it('a signature has an end', () => {
    const slip = (strokes: number[][]) => slipSchema.safeParse({ request: randomUUID(), date: '2026-12-01', projectId: null, customer: 'Berger', done: 'x', material: [], lines: [], signature: { name: 'Eva', strokes, at: '2026-12-01T10:00:00.000Z' } }).success;
    const long = (points: number) => [Array.from({ length: points }, () => 5)];
    expect([slip(long(MOST_POINTS)), slip(long(MOST_POINTS + 2))]).toEqual([true, false]);
  });
});
