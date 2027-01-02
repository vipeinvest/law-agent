import 'server-only';
import type { DbClient } from '@/db/client';
import type { AccountBooking, OvertimeDecision } from '@/domain/settlement';
import { perPerson } from './batch';

export type OfMonth<T> = T & { user_id: string; year: number; month: number };

const decisions = perPerson(
  (db, ids: string[], orgId: string) => db.query<OfMonth<OvertimeDecision>>(`select user_id, year, month, mode, pay50, pay100, pay_extra as "payExtra" from zt_overtime_decisions where org_id = $1 and user_id = any($2::uuid[])`, [orgId, ids]).then((r) => r.rows),
  (d) => d.user_id,
);
const bookings = perPerson(
  (db, ids: string[], orgId: string) => db.query<OfMonth<AccountBooking>>(`select id, user_id, year, month, kind, minutes, reason from zt_account_bookings where org_id = $1 and user_id = any($2::uuid[]) order by created_at, id`, [orgId, ids]).then((r) => r.rows),
  (b) => b.user_id,
);

/** What people entered about the time account of a month besides the times. */
export async function accountEntries(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<{ decision: OvertimeDecision | null; bookings: AccountBooking[] }> {
  const ofMonth = (x: { year: number; month: number }) => x.year === year && x.month === month;
  const [all, booked] = await Promise.all([decisions(db, userId, orgId), bookings(db, userId, orgId)]);
  const d = all.find(ofMonth);
  return { decision: d ? { mode: d.mode, pay50: d.pay50, pay100: d.pay100, payExtra: d.payExtra } : null, bookings: booked.filter(ofMonth).map(({ id, kind, minutes, reason }) => ({ id, kind, minutes, reason })) };
}
