import 'server-only';
import type { DbClient } from '@/db/client';
import { restingUntil } from '@/domain/rules';
import { addDays, localDateTimeToInstant, toISODate } from '@/domain/time';
import type { ISOInstant, TimeEntry } from '@/domain/types';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { endOf, ownDuties, startOf } from './oncall';
import { listEntriesOf, toEntry } from './repo';
import type { PlanDay } from './roster';

/** From when on somebody may work again after a late evening or a call-out at night; null where the usual start is late enough. */
export async function restOver(db: DbClient, org: OrgRow, user: UserRow, plan: Record<string, PlanDay[]>, now: ISOInstant): Promise<ISOInstant | null> {
  const tz = org.time_zone;
  const today = toISODate(now, tz);
  const from = addDays(today, -14);
  const booked = (await listEntriesOf(db, org.id, [user.id], from, today)).map(toEntry);
  // days on call get into the records only once they are over
  const ahead = (await ownDuties(db, { org, user }, addDays(today, -2), today)).filter((d) => d.state === 'ahead' || d.state === 'due');
  const onCall = ahead.map((d): TimeEntry => ({ id: d.date, userId: user.id, date: d.date, startAt: startOf(d, tz), endAt: endOf(d, tz), breakMinutes: 0, durationMinutes: null, type: 'oncall', location: 'office', projectId: null, note: null, source: 'plan', status: 'submitted' }));
  const shifts = Object.entries(plan).flatMap(([date, list]) => list.filter((p) => !p.absent).map((p) => ({ date, start: localDateTimeToInstant(date, p.start, tz) })));
  const last = booked.filter((e) => e.type !== 'oncall' && e.endAt && e.endAt <= now).sort((a, b) => a.endAt!.localeCompare(b.endAt!)).at(-1);
  if (!last) return null;
  const next = shifts.filter((x) => x.start > last.endAt!).sort((a, b) => a.start.localeCompare(b.start))[0];
  // the second part of a split day
  if (next?.date === last.date && !onCall.some((d) => d.startAt! <= last.startAt! && last.startAt! < d.endAt!)) return null;
  return restingUntil([...booked, ...onCall], userEmployment(user), orgRules(org), undefined, now, next?.start ?? null);
}
