import { z } from 'zod';
import { tk } from '@/i18n/core';
import { isoDate } from './fields';

export const EXPENSE_KINDS = { material: tk('Material und Werkzeug'), travel: tk('Bahn, Bus, Taxi, Tanken'), parking: tk('Parken und Maut'), lodging: tk('Unterkunft'), food: tk('Essen und Bewirtung'), other: tk('Sonstiges') } as const;
export type ExpenseKind = keyof typeof EXPENSE_KINDS;

export const expenseRulesSchema = z.object({
  /** People can enter expenses. */
  on: z.boolean(),
  /** Wage type for payroll. */
  code: z.string().trim().max(20),
});
export type ExpenseRules = z.infer<typeof expenseRulesSchema>;
export function expenseRules(settings: Record<string, unknown> | null | undefined): ExpenseRules {
  const p = expenseRulesSchema.safeParse(settings?.expenses);
  return p.success ? p.data : { on: false, code: '' };
}

export const MAX_EXPENSE = 50_000;
export const expenseSchema = z.object({
  date: isoDate,
  kind: z.enum(Object.keys(EXPENSE_KINDS) as [ExpenseKind, ...ExpenseKind[]]),
  purpose: z.string().trim().min(1).max(200),
  amount: z.number().min(0.01).max(MAX_EXPENSE).transform((n) => Math.round(n * 100) / 100),
});
export type ExpenseInput = z.infer<typeof expenseSchema>;

export type ExpenseState = 'open' | 'refused' | 'paid' | 'settled';
export interface Expense extends ExpenseInput {
  id: string;
  /** Kind of file of the receipt; null without one. */
  receipt: ReceiptType | null;
  state: ExpenseState;
  /** Why it is not paid. */
  refused: string | null;
  /** When it was given back in cash or by bank transfer. */
  settledOn: string | null;
  /** Another one as soon as anything about the expense changes, its receipt included. */
  version: string;
}

/** A receipt with more is refused; photos are made smaller on the phone first. */
export const MAX_RECEIPT = 8 * 1024 * 1024;
export const RECEIPT_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const;
export type ReceiptType = keyof typeof RECEIPT_TYPES;
/** What a file is by its first bytes, whatever it calls itself; null for what a browser does not show. */
export function receiptType(b: Uint8Array): ReceiptType | null {
  const text = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  return text(0, 5) === '%PDF-' ? 'application/pdf' : null;
}

export const totalOfExpenses = (list: Array<Pick<Expense, 'amount'>>): number => list.reduce((n, x) => n + Math.round(x.amount * 100), 0) / 100;

/** Expenses that stand there twice: the same receipt, or the same person, day and amount. */
export function repeated(all: Array<Pick<Expense, 'id' | 'date' | 'amount' | 'state'> & { userId: string; sha256: string | null }>): Set<string> {
  const groups = new Map<string, string[]>();
  for (const x of all)
    if (x.state !== 'refused')
      for (const key of [x.sha256 && `receipt ${x.sha256}`, `${x.userId} ${x.date} ${x.amount}`]) if (key) groups.set(key, [...(groups.get(key) ?? []), x.id]);
  return new Set([...groups.values()].filter((g) => g.length > 1).flat());
}
