import 'server-only';
import type { DbClient } from '@/db/client';
import { addDays } from '@/domain/time';
import type { ISODate } from '@/domain/types';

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
