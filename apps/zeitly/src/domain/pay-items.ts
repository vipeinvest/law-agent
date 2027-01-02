import { parseEuro } from './costs';

/** Units of an item for payroll, by the names the payroll files use. */
export const PAY_UNITS = { eur: 'Euro', h: 'Stunden', d: 'Tage', st: 'Stück', km: 'Kilometer' } as const;
export type PayUnit = keyof typeof PAY_UNITS;
/** Where an item came from when it was counted from trips; those from an allowance have its id. */
export const TRIP_ITEMS = '00000000-0000-4000-8000-0000000000f1';
/** The same for the allowances for business journeys. */
export const JOURNEY_ITEMS = '00000000-0000-4000-8000-0000000000f2';
/** The same for expenses that people laid out. */
export const EXPENSE_ITEMS = '00000000-0000-4000-8000-0000000000f3';

/** Counted from what people entered, each with a card of its own on the export page. */
export const isCounted = (allowance: string | null | undefined): boolean => !!allowance && [TRIP_ITEMS, JOURNEY_ITEMS, EXPENSE_ITEMS].includes(allowance);

/** A figure as people type it here, also less than nothing for a deduction: "150", "-30", "1.250,50"; null when it is none. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/^[−–]/, '-');
  const n = parseEuro(t.replace(/^[-+]\s*/, ''));
  return n === null || n === 0 ? null : t.startsWith('-') ? -n : n;
}

/** "1.250,50 €", "-3 Stück" */
export function fmtAmount(qty: number, unit: PayUnit): string {
  const n = new Intl.NumberFormat('de-DE', { minimumFractionDigits: unit === 'eur' ? 2 : 0, maximumFractionDigits: 2 }).format(qty);
  return `${n} ${unit === 'eur' ? '€' : unit === 'km' || unit === 'h' ? unit : PAY_UNITS[unit]}`;
}
