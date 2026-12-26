import { z } from 'zod';

/** A day that exists, in a range the calculations are made for. */
export const isoDate = z
  .string()
  .regex(/^(19|20|21)\d{2}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, 'Dieses Datum gibt es nicht.');

export const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
