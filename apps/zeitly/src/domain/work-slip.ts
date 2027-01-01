import { z } from 'zod';
import { tk } from '@/i18n/core';
import { isoDate } from './fields';

/** What was done at a customer's, for the form on the phone, the customer who signs it, and the invoice. */
export interface SlipLine {
  label: string;
  minutes: number;
}
export interface SlipSheet {
  project: string | null;
  customer: string | null;
  done: string;
  material: string[];
  lines: SlipLine[];
}

/** The field of a signature; its lines are kept as points, so that they stay sharp on paper. */
export const PAD = { width: 600, height: 200 };
/** x and y in turn. */
export type Stroke = number[];
export const MOST_POINTS = 8000;
/** How long after the work a slip can still be written. */
export const SLIP_DAYS = 31;

const line = (max: number) => z.string().max(max * 2).transform((s) => s.trim().replace(/\s+/g, ' ')).pipe(z.string().max(max));
const stroke = z
  .array(z.number().int().min(0).max(PAD.width))
  .min(2)
  .refine((s) => s.length % 2 === 0 && s.every((n, i) => i % 2 === 0 || n <= PAD.height));
export const signatureSchema = z.object({
  name: line(120).pipe(z.string().min(1)),
  strokes: z.array(stroke).min(1).max(400).refine((all) => all.reduce((n, s) => n + s.length, 0) <= MOST_POINTS),
  /** By the clock of the phone: without a connection the slip arrives later. */
  at: z.string().datetime(),
});
export const slipSchema = z
  .object({
    request: z.string().uuid(),
    date: isoDate,
    projectId: z.string().uuid().nullable(),
    customer: line(160),
    done: z.string().max(4000).transform((s) => s.trim()),
    material: z.array(line(200)).max(60).transform((m) => m.filter(Boolean)),
    lines: z.array(z.object({ label: line(80).pipe(z.string().min(1)), minutes: z.number().int().min(1).max(1440) })).max(20),
    /** null: nobody was there to sign. */
    signature: signatureSchema.nullable(),
  })
  .refine((b) => b.projectId || b.customer, { message: tk('Bitte trag ein, für wen du gearbeitet hast.') })
  .refine((b) => b.done || b.material.length || b.lines.length, { message: tk('Bitte trag ein, was gemacht wurde.') });
export type SlipInput = z.input<typeof slipSchema>;

/** What the person who writes the slip did; other lines are for those who came along. */
export const OWN_LINES = ['Arbeit', 'Fahrt'];
export const totalOf = (lines: SlipLine[]): number => lines.reduce((n, l) => n + l.minutes, 0);

/** The lines of a signature as a path, for the screen and for the paper. A dot is a very short line, else it would not be drawn. */
export const strokePath = (strokes: Stroke[]): string =>
  strokes.map((s) => (s.length < 4 ? `M${s[0]} ${s[1]}l0.5 0` : s.reduce((d, n, i) => d + (i % 2 ? ` ${n}` : `${i ? 'L' : 'M'}${n}`), ''))).join('');

/** One entry per line, as it is typed. */
export const materialOf = (text: string): string[] => text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
