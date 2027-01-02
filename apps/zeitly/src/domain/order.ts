import { z } from 'zod';

const COUNTRIES = 'BE|BG|CH|CY|CZ|DE|DK|EE|EL|ES|FI|FR|GB|HR|HU|IE|IT|LI|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI';
const FOREIGN = new RegExp(`^(?:${COUNTRIES})(?=.*\\d.*\\d)[A-Z0-9+*]{2,14}$`);
/** "atu 123 456 78" → "ATU12345678"; null when it cannot be one, such as "keine". */
export function parseUid(text: string): string | null {
  const uid = text.toUpperCase().replace(/[\s.-]/g, '');
  return /^ATU\d{8}$/.test(uid) || FOREIGN.test(uid) ? uid : null;
}

/** On one line: it goes into mails where every line has a meaning. An address pasted over several lines stays readable. */
export const oneLine = (text: string) => text.normalize('NFC').trim().replace(/\s*[\r\n]+\s*/g, ', ').replace(/,(?:\s*,)+/g, ',').replace(/[\s\p{C}]+/gu, ' ').trim();
/** For the invoice; web addresses have no place there. */
export const isPlain = (text: string) => oneLine(text).length >= 2 && !/:\/\/|www\.|[<>]|\w\.[a-z]{2,}\//i.test(oneLine(text));
const line = (max: number) => z.string().max(max).refine(isPlain).transform(oneLine);
export const orderSchema = z.object({
  company: line(200),
  address: line(300),
  /** Small businesses have none. */
  uid: z
    .string()
    .max(30)
    .nullable()
    .transform((s) => (s?.trim() ? s : null))
    .refine((s) => s === null || parseUid(s) !== null)
    .transform((s) => (s === null ? null : parseUid(s))),
  billingEmail: z.string().trim().email().max(200),
  /** The price and the version of the terms that were on the page. */
  price: z.string().min(1).max(500),
  terms: z.string().min(1).max(100),
  /** Terms and data-processing agreement, on behalf of the company. */
  accepted: z.literal(true),
});
export type OrderInput = z.infer<typeof orderSchema>;
