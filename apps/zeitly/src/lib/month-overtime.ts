import 'server-only';
import type { DbClient } from '@/db/client';
import { overtimeCost, type OvertimeCost } from '@/domain/overtime-cost';
import type { Session } from './auth';
import { hourlyRate } from './departments';
import { evaluateOrgMonth } from './export/common';
import { inSalary } from './export/wages';
import { listUsers } from './repo';

/** What the overtime of a month costs, by the rates of today. What an all-in salary covers is decided as for payroll. */
export async function monthOvertime(db: DbClient, s: Session, year: number, month: number, percent: { percent50: number; percent100: number }): Promise<OvertimeCost> {
  // an approved month keeps no rates, and people who left since had one
  const rates = new Map((await listUsers(db, s.org.id, { includeInactive: true })).map((u) => [u.id, hourlyRate(u)]));
  const { employees } = await evaluateOrgMonth(db, s, year, month);
  return overtimeCost(
    employees.map(({ user, summary, employment }) => {
      const covered = inSalary(summary, employment);
      return { ot50: summary.overtime50Minutes - covered.ot50, ot100: summary.overtime100Minutes - covered.ot100, rate: rates.get(user.id) ?? null };
    }),
    percent,
  );
}
