import 'server-only';
import type { DbClient } from '@/db/client';
import { addDays, monthRange } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import type { Session } from './auth';
import { orgRules, type OrgRow } from './org';
import { visibleUsers } from './repo';

/** So many days within the last 90 count as regular; a day now and then needs no agreement. */
export const REGULAR_DAYS = 5;

export interface TeleworkWithoutAgreement {
  id: string;
  name: string;
  days: number;
}

/** Who regularly works from home without the written agreement noted in the contract data (§ 2h AVRAG). */
export async function teleworkWithoutAgreement(db: DbClient, orgId: string, today: ISODate): Promise<TeleworkWithoutAgreement[]> {
  const { rows } = await db.query<TeleworkWithoutAgreement>(
    `select u.id, u.name, count(distinct e.date)::int as days
     from zt_time_entries e join zt_users u on u.id = e.user_id
     where e.org_id = $1 and e.date > $2 and e.date <= $3::date and e.location = 'remote' and e.type = 'work' and e.deleted_at is null
       and u.active and u.deleted_at is null and coalesce(u.employment->>'endDate', '9999') >= $3::date::text and coalesce(u.employment->>'teleworkAgreement', 'false') <> 'true'
     group by u.id, u.name having count(distinct e.date) >= ${REGULAR_DAYS} order by u.name`,
    [orgId, addDays(today, -90), today],
  );
  return rows;
}

export interface TeleworkYear {
  pn: string;
  name: string;
  /** Days worked from home only, from January up to the last month asked for. */
  months: number[];
  total: number;
  /** Months with such days that are not approved yet. */
  open: number[];
}

/** Days worked from home only per month up to this one: as approved, or as recorded while a month is open. */
export async function teleworkDays(db: DbClient, org: OrgRow, userIds: string[], year: number, month: number): Promise<Map<string, Pick<TeleworkYear, 'months' | 'total' | 'open'>>> {
  const { rows } = await db.query<{ user_id: string; month: number; days: number; approved: boolean }>(
    `with closed as (
       select user_id, month, coalesce((summary->>'remoteOnlyDays')::int, 0) as days from zt_periods
       where org_id = $1 and user_id = any($2::uuid[]) and year = $3 and month <= $4 and status in ('approved', 'exported')
     ), recorded as (
       select user_id, date from zt_time_entries
       where org_id = $1 and user_id = any($2::uuid[]) and date between $5 and $6 and deleted_at is null and (type = 'work' or (type = 'travel' and $7))
         and (duration_minutes is not null or (start_at is not null and end_at is not null))
       group by user_id, date
       having bool_and(location = 'remote') and sum(case when start_at is not null and end_at is not null then greatest(0, extract(epoch from end_at - start_at) / 60 - break_minutes) else duration_minutes end) > 0
     )
     select user_id, month, days, true as approved from closed where days > 0
     union all
     select r.user_id, extract(month from r.date)::int, count(*)::int, false from recorded r
     where not exists (select 1 from closed c where c.user_id = r.user_id and c.month = extract(month from r.date)::int)
     group by 1, 2 order by 2`,
    [org.id, userIds, year, month, `${year}-01-01`, monthRange(year, month).to, orgRules(org).travelCountsAsWork],
  );
  const out = new Map<string, Pick<TeleworkYear, 'months' | 'total' | 'open'>>();
  for (const r of rows) {
    const t = out.get(r.user_id) ?? { months: Array<number>(month).fill(0), total: 0, open: [] };
    t.months[r.month - 1] = r.days;
    t.total += r.days;
    if (!r.approved) t.open.push(r.month);
    out.set(r.user_id, t);
  }
  return out;
}

/** The same for payroll, which reports the days of the year on the wage slip (L16): everybody who had any, also people who left. */
export async function teleworkYear(db: DbClient, s: Session, year: number, month: number, userIds?: string[]): Promise<TeleworkYear[]> {
  const users = (await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => !userIds || userIds.includes(u.id));
  const days = await teleworkDays(db, s.org, users.map((u) => u.id), year, month);
  return users.flatMap((u) => (days.has(u.id) ? [{ pn: u.personnel_no || '', name: u.name, ...days.get(u.id)! }] : [])).sort((a, b) => a.name.localeCompare(b.name, 'de'));
}
