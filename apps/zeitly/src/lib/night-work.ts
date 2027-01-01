import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { NIGHTS_A_YEAR, nightsOf, YEARLY_FROM_AGE } from '@/domain/night-work';
import { countsAsWork } from '@/domain/rules';
import { addYears } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { orgRules, type OrgRow } from './org';
import { listOrgAbsences, listUsers, toEntry, withKnownBreaks, type EntryRow } from './repo';
import { listPublishedShifts } from './repo-v2';
import { shiftTimes } from './roster';

export interface NightWorker {
  id: string;
  name: string;
  departmentId: string | null;
  /** Nights of the last year, of this one, and those the published roster adds until its end. */
  before: number;
  now: number;
  planned: number;
  /** Whether 48 nights are reached, or will be by the roster. */
  entitled: 'now' | 'planned' | null;
  /** The check is due every year, not every second. */
  yearly: boolean;
}

/** Only what touches the time between 22 and 5: a year of a whole company is a lot to read. */
const AT_NIGHT = `start_at is not null and end_at is not null and deleted_at is null and ((start_at at time zone $4)::date <> (end_at at time zone $4)::date or (start_at at time zone $4)::time < '05:00' or (end_at at time zone $4)::time > '22:00')`;
const spanOf = (today: ISODate) => ((year) => ({ year, from: `${year - 1}-01-01`, to: `${year}-12-31` }))(Number(today.slice(0, 4)));

/** Whether anybody works far enough into the night at all. */
export async function hasNightWork(db: DbClient, org: OrgRow, today: ISODate): Promise<boolean> {
  const { from, to } = spanOf(today);
  // three hours after 22 end at one in the morning at the earliest, and three hours before 5 begin at two at the latest
  const { rows } = await db.query(
    `select 1 from zt_time_entries where org_id = $1 and date between $2 and $3 and ${AT_NIGHT}
     and ((start_at at time zone $4)::date <> (end_at at time zone $4)::date or (start_at at time zone $4)::time <= '02:00') limit 1`,
    [org.id, from, to, org.time_zone],
  );
  return rows.length > 0;
}

/** Who worked at night last year or this year, and who of them may have a free health check (§ 12b AZG). */
export async function nightWork(db: DbClient, org: OrgRow, today: ISODate): Promise<NightWorker[]> {
  const { year, from, to } = spanOf(today);
  const rules = orgRules(org);
  const { rows } = await db.query<EntryRow>(`select * from zt_time_entries where org_id = $1 and date between $2::date - 1 and $3 and ${AT_NIGHT}`, [org.id, from, to, org.time_zone]);
  const entries = rows.map(withKnownBreaks).map(toEntry).filter((e) => countsAsWork(e, rules));
  const shifts = await listPublishedShifts(db, org.id, today, to);
  const absences = await listOrgAbsences(db, org.id, today, to, 'approved');
  const users = (await listUsers(db, org.id)).filter((u) => u.active);
  return users
    .map((u) => {
      const worked = nightsOf(entries.filter((e) => e.userId === u.id).map((e) => ({ startAt: e.startAt!, endAt: e.endAt!, breakMinutes: e.breakMinutes, breaks: e.breaks })), org.time_zone);
      const ahead = shifts.filter((x) => x.user_id === u.id && !absences.some((a) => a.user_id === u.id && a.date_from <= x.date && a.date_to >= x.date));
      const planned = nightsOf(ahead.map((x) => ({ ...shiftTimes(x, org.time_zone), breakMinutes: x.break_minutes })), org.time_zone).filter((n) => n >= today && n <= to && !worked.includes(n)).length;
      const inYear = (y: number) => worked.filter((n) => n.startsWith(`${y}-`)).length;
      const [before, now] = [inYear(year - 1), inYear(year)];
      const birthDate = u.employment?.birthDate;
      const entitled: NightWorker['entitled'] = Math.max(before, now) >= NIGHTS_A_YEAR ? 'now' : now + planned >= NIGHTS_A_YEAR ? 'planned' : null;
      return { id: u.id, name: u.name, departmentId: u.department_id, before, now, planned, entitled, yearly: !!birthDate && addYears(birthDate, YEARLY_FROM_AGE) <= today };
    })
    .filter((p) => p.before + p.now + p.planned > 0)
    .sort(byName);
}
