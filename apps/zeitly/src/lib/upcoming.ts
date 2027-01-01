import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { agreedOn, weekDaysOf } from '@/domain/contract';
import { needsWorkPermit } from '@/domain/onboarding';
import { SUBSIDY_STAFF } from '@/domain/sick-leave';
import { addDays, addYears } from '@/domain/time';
import { orgRules, userEmployment, type OrgRow } from './org';
import { listUsers } from './repo';
import { sickPayAhead } from './sick-pay';
import { vacationSwitch, workdaySwitches } from './vacation';
import { subsidyList } from './sick-subsidy';

export interface Upcoming {
  id: string;
  name: string;
  date: string;
  kind: 'permit' | 'last_day' | 'service' | 'subsidy' | 'half_pay' | 'no_pay' | 'workdays';
}

const PERMIT_DAYS = 90;
const LAST_DAY_DAYS = 60;
export const SERVICE_YEARS = 25;
const SUBSIDY_CLAIM_DAYS = 90;
const SICK_PAY_DAYS = 21;
const WORKDAYS_DAYS = 60;

/**
 * What somebody in the office has to think of in time: work permits that end, last days of work, and the 25th year of
 * service, from which on six weeks of vacation are due (UrlG § 2); it stays until the contract says so. A permit that is over stays until a new date is entered.
 * Also sick leaves for which the subsidy of the AUVA can soon no longer be claimed, and those for which full or half pay
 * ends soon, or did in the last days. And open vacation that is to be converted since somebody works on another number of
 * days a week.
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
    const jubilee = emp.startDate ? addYears(emp.startDate, SERVICE_YEARS) : null;
    const contract = agreedOn(emp, today);
    const sixWeeks = contract.vacationDaysPerYear >= 6 * weekDaysOf(contract);
    return [
      ...(permit && !(last && last < permit) ? [{ ...who, date: permit, kind: 'permit' as const }] : []),
      ...(last && last <= addDays(today, LAST_DAY_DAYS) ? [{ ...who, date: last, kind: 'last_day' as const }] : []),
      ...(jubilee && !sixWeeks && !(last && last < jubilee) && jubilee <= addDays(today, 60) ? [{ ...who, date: jubilee, kind: 'service' as const }] : []),
    ];
  });
  const { cases } = await subsidyList(db, org, today);
  out.push(...cases.filter((c) => (c.state === 'open' || c.state === 'check' || c.state === 'running') && c.staff <= SUBSIDY_STAFF && c.deadline <= addDays(today, SUBSIDY_CLAIM_DAYS)).map((c) => ({ id: c.userId, name: c.name, date: c.deadline, kind: 'subsidy' as const })));
  for (const x of (await sickPayAhead(db, org, today)).filter((p) => users.some((u) => u.id === p.userId))) {
    const near = (date: string | null): date is string => !!date && date >= addDays(today, -7) && date <= addDays(today, SICK_PAY_DAYS);
    if (near(x.half)) out.push({ id: x.userId, name: x.name, date: x.half, kind: 'half_pay' });
    if (near(x.none)) out.push({ id: x.userId, name: x.name, date: x.none, kind: 'no_pay' });
  }
  for (const u of users.filter((x) => workdaySwitches(userEmployment(x, orgRules(org)), today).some((c) => c.from >= addDays(today, -WORKDAYS_DAYS)))) {
    const due = await vacationSwitch(db, org, u, today);
    if (due && due.from >= addDays(today, -WORKDAYS_DAYS)) out.push({ id: u.id, name: u.name, date: due.from, kind: 'workdays' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || byName(a, b));
}
