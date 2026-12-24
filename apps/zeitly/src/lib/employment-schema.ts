import { z } from 'zod';

export const employmentSchema = z.object({
  weeklyMinutes: z.number().int().min(0).max(3600),
  workDays: z.array(z.number().int().min(1).max(7)).min(0).max(7),
  dailyPattern: z.record(z.string(), z.number().int().min(0).max(720)).optional(),
  recordMode: z.enum(['full', 'duration_only']),
  gleitzeit: z.boolean(),
  vacationDaysPerYear: z.number().min(0).max(60),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  trackingStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  recordsTime: z.boolean().optional(),
  openingBalanceMinutes: z.number().int().min(-60000).max(60000),
  allIn: z.boolean(),
  azgExempt: z.boolean().optional(),
  teleworkAgreement: z.boolean().optional(),
  targetMode: z.enum(['contract', 'plan']).optional(),
  autoAdoptPlan: z.boolean().optional(),
  hourlyCost: z.number().min(0).max(1000).nullable().optional(),
});
