import { describe, expect, it } from 'vitest';
import { expenseRules, receiptType, repeated, totalOfExpenses } from '@/domain/expenses';

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('expenses', () => {
  it('are off until the company switches them on', () => {
    expect(expenseRules(undefined)).toEqual({ on: false, code: '' });
    expect(expenseRules({ expenses: { on: true } })).toEqual({ on: false, code: '' }); // damaged
    expect(expenseRules({ expenses: { on: true, code: '4100' } })).toEqual({ on: true, code: '4100' });
  });

  it('add up to the cent', () => {
    expect(totalOfExpenses(Array.from({ length: 10 }, () => ({ amount: 0.1 })))).toBe(1);
    expect(totalOfExpenses([{ amount: 1.1 }, { amount: 2.2 }])).toBe(3.3);
  });

  it('a receipt is what its first bytes say', () => {
    expect(receiptType(bytes('\xff\xd8\xff\xe0rest'))).toBe('image/jpeg');
    expect(receiptType(bytes('\x89PNG\r\n\x1a\nrest'))).toBe('image/png');
    expect(receiptType(bytes('RIFF1234WEBPVP8 '))).toBe('image/webp');
    expect(receiptType(bytes('%PDF-1.7'))).toBe('application/pdf');
    for (const other of ['', '%PD', '<svg xmlns="x">', '<html>', 'GIF89a', 'RIFF1234WAVE', '\x00\x00\x00\x18ftypheic']) expect(receiptType(bytes(other)), other).toBeNull();
  });

  it('that stand there twice are found by receipt, or by person, day and amount', () => {
    const x = (id: string, more: object = {}) => ({ id, userId: 'a', date: '2026-03-02', amount: 10, state: 'open' as const, sha256: null, ...more });
    expect([...repeated([x('1'), x('2')])].sort()).toEqual(['1', '2']);
    expect(repeated([x('1'), x('2', { amount: 10.01 }), x('3', { date: '2026-03-03' }), x('4', { userId: 'b' })]).size).toBe(0);
    expect([...repeated([x('1', { sha256: 's' }), x('2', { sha256: 's', userId: 'b', amount: 99 })])].sort()).toEqual(['1', '2']);
    expect(repeated([x('1'), x('2', { state: 'refused' })]).size).toBe(0);
  });
});
