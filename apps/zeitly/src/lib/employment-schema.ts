import { z } from 'zod';
import { isoDate } from '@/domain/fields';

const terms = {
  weeklyMinutes: z.number().int().min(0).max(3600),
  workDays: z.array(z.number().int().min(1).max(7)).min(0).max(7),
  dailyPattern: z.record(z.string(), z.number().int().min(0).max(720)).optional(),
  gleitzeit: z.boolean(),
  allIn: z.boolean(),
  targetMode: z.enum(['contract', 'plan']).optional(),
};

export const employmentSchema = z.object({
  ...terms,
  earlier: z
    .array(z.object({ ...terms, vacationDaysPerYear: z.number().min(0).max(60).optional(), until: isoDate }))
    .max(60)
    .refine((list) => list.every((e, i) => !i || list[i - 1].until < e.until), 'Die Verträge überschneiden sich.')
    .optional(),
  recordMode: z.enum(['full', 'duration_only']),
  vacationDaysPerYear: z.number().min(0).max(60),
  startDate: isoDate.nullable().optional(),
  endDate: isoDate.nullable().optional(),
  trackingStart: isoDate.nullable().optional(),
  recordsTime: z.boolean().optional(),
  openingBalanceMinutes: z.number().int().min(-60000).max(60000),
  azgExempt: z.boolean().optional(),
  overtimeRule: z.enum(['pay', 'time']).nullable().optional(),
  holidayRule: z.enum(['pay', 'time']).nullable().optional(),
  teleworkAgreement: z.boolean().optional(),
  birthDate: isoDate.nullable().optional(),
  autoAdoptPlan: z.boolean().optional(),
  hourlyCost: z.number().min(0).max(1000).nullable().optional(),
});
