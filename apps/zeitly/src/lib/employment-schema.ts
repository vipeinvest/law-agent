import { z } from 'zod';
import { AVERAGING, sameDays, termsOfWeeks } from '@/domain/contract';
import { fitsWeek } from '@/domain/day-hours';
import { isoDate } from '@/domain/fields';
import { weekStart } from '@/domain/time';
import type { ContractTerms } from '@/domain/types';
import { ApiError } from './api';

const week = z.record(z.string().regex(/^[1-7]$/), z.number().int().min(1).max(720)).refine((h) => Object.keys(h).length > 0, 'In jeder der beiden Wochen muss es einen Arbeitstag geben.');
export const twoWeeksSchema = z.object({ since: isoDate.refine((d) => weekStart(d) === d, 'Die erste Woche beginnt an einem Montag.'), first: week, second: week });

const terms = {
  weeklyMinutes: z.number().int().min(0).max(3600),
  workDays: z.array(z.number().int().min(1).max(7)).min(0).max(7),
  dailyPattern: z.record(z.string(), z.number().int().min(0).max(720)).optional(),
  weeks: twoWeeksSchema.optional(),
  gleitzeit: z.boolean(),
  allIn: z.boolean(),
  targetMode: z.enum(['contract', 'plan']).optional(),
  readinessWeekMinutes: z.number().int().min(2400).max(3600).optional(),
  averagingWeekMinutes: z.number().int().min(AVERAGING.min).max(AVERAGING.max).optional(),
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
  bakerApprentice: z.boolean().optional(),
  everySaturday: z.boolean().optional(),
  euDriver: z.boolean().optional(),
  autoAdoptPlan: z.boolean().optional(),
  maxMonthMinutes: z.number().int().min(60).max(18000).nullable().optional(),
  hourlyCost: z.number().min(0).max(1000).nullable().optional(),
  helper: z.boolean().optional(),
  anyDepartment: z.boolean().optional(),
  casual: z.boolean().optional(),
  freelance: z.boolean().optional(),
});

/** Hours of single days have to make up the week, two weeks in turn its average. What was stored before stays as it is while nothing of it changes. */
export function assertDayHours(next: ContractTerms, stored?: ContractTerms | null): void {
  if (next.weeks) {
    const both = termsOfWeeks(next.weeks);
    if (next.targetMode !== 'plan' && !next.dailyPattern && both.weeklyMinutes === next.weeklyMinutes && String(both.workDays) === String([...next.workDays].sort())) return;
    throw new ApiError(400, 'Die beiden Wochen passen nicht zu den Wochenstunden und Arbeitstagen.');
  }
  if (!next.dailyPattern || next.targetMode === 'plan' || fitsWeek(next.workDays, next.weeklyMinutes, next.dailyPattern)) return;
  if (stored?.dailyPattern && sameDays(next, stored)) return;
  throw new ApiError(400, 'Die Stunden der Tage ergeben zusammen nicht die Wochenstunden.');
}
