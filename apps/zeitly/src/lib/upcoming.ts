import 'server-only';
import type { DbClient } from '@/db/client';
import { contractOn } from '@/domain/contract';
import { needsWorkPermit } from '@/domain/onboarding';
import { addDays } from '@/domain/time';
import { orgRules, userEmployment, type OrgRow } from './org';
import { listUsers } from './repo';

export interface Upcoming {
  id: string;
  name: string;
  date: string;
  kind: 'permit' | 'last_day' | 'service';
}

const PERMIT_DAYS = 90;
const LAST_DAY_DAYS = 60;
const SERVICE_YEARS = 25;

/** The same day some years later; the 29th of February becomes the first of March. */
const yearsLater = (date: string, years: number): string => {
  const day = `${Number(date.slice(0, 4)) + years}${date.slice(4)}`;
  return day.endsWith('-02-29') && new Date(`${day}T00:00:00Z`).getUTCMonth() !== 1 ? `${day.slice(0, 4)}-03-01` : day;
};

/**
 * What somebody in the office has to think of in time: work permits that end, last days of work, and the 25th year of
 * service, from which on six weeks of vacation are due (UrlG § 2). A permit that is over stays until a new date is entered.
 */
export async function upcoming(db: DbClient, org: OrgRow, today: string): Promise<Upcoming[]> {
  const users = (await listUsers(db, org.id)).filter((u) => u.active && !((u.employment?.endDate ?? '9999') < today));
  const { rows } = await db.query<{ user_id: string; until: string; nationality: string | null }>(
    `select user_id, data->'employment'->>'workPermitValidUntil' as until, data->'person'->>'nationality' as nationality from zt_employee_profiles where org_id = $1 and data->'employment'->>'workPermitValidUntil' <= $2`,
    [org.id, addDays(today, PERMIT_DAYS)],
  );
  // a date from before stays stored when somebody becomes a citizen and needs none any more
  const permits = new Map(rows.filter((r) => !r.nationality || needsWorkPermit(r.nationality)).map((r) => [r.user_id, r.until]));
  const out: Upcoming[] = users.flatMap((u) => {
    const emp = userEmployment(u, orgRules(org));
    const who = { id: u.id, name: u.name };
    const [permit, last] = [permits.get(u.id), emp.endDate];
    const jubilee = emp.startDate ? yearsLater(emp.startDate, SERVICE_YEARS) : null;
    const contract = contractOn(emp, today);
    const sixWeeks = contract.vacationDaysPerYear >= 6 * contract.workDays.length;
    return [
      ...(permit && !(last && last < permit) ? [{ ...who, date: permit, kind: 'permit' as const }] : []),
      ...(last && last <= addDays(today, LAST_DAY_DAYS) ? [{ ...who, date: last, kind: 'last_day' as const }] : []),
      ...(jubilee && !sixWeeks && !(last && last < jubilee) && jubilee >= addDays(today, -30) && jubilee <= addDays(today, 60) ? [{ ...who, date: jubilee, kind: 'service' as const }] : []),
    ];
  });
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, 'de'));
}
