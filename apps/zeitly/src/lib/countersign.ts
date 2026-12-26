import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { listCorrections, touches } from './correction-store';
import { inTx, lockUsers } from './locks';
import type { UserRow } from './org';
import type { EvaluatedPeriod } from './period';
import { getPeriod, isFrozenStatus, recordsTime, type PeriodRow } from './repo';
import { trialOf } from './trial';
import { monthRange } from '@/domain/time';

/** When the employee confirmed the month as it is approved now; a confirmation of an earlier approval does not count. */
export function countersignedAt(p: PeriodRow | null | undefined): string | null {
  return p?.approved_at && p.countersigned_at && p.countersigned_approval && Date.parse(p.countersigned_approval) === Date.parse(p.approved_at) ? p.countersigned_at : null;
}

/**
 * Whether the approved month is something its person never confirmed: handed in by the employer or not at all, or
 * changed since. `unconfirmed` asks the same in SQL, for lists.
 */
export function needsCountersign(e: Pick<EvaluatedPeriod, 'period' | 'submission' | 'changedAfterSubmission' | 'recalculatedAfterSubmission'>): boolean {
  const p = e.period;
  if (!p || !isFrozenStatus(p.status) || !p.approved_at || p.approved_by === p.user_id || e.submission?.by === 'unknown' || countersignedAt(p)) return false;
  return e.submission?.by !== 'employee' || e.changedAfterSubmission || e.recalculatedAfterSubmission;
}
export const unconfirmed = (p: string) => `(${p}.status in ('approved','exported') and ${p}.approved_at is not null and ${p}.snapshot is not null
  and ${p}.approved_by is distinct from ${p}.user_id and ${p}.countersigned_approval is distinct from ${p}.approved_at
  and (${p}.submitted_at is null or ${p}.submitted_by <> ${p}.user_id
    or (${p}.submitted_by = ${p}.user_id and 'true' in (coalesce(${p}.snapshot->>'changedAfterSubmission', ''), coalesce(${p}.snapshot->>'recalculatedAfterSubmission', '')))))`;

/** Whether the person has a login and the pages that ask; for others an open confirmation is not worth a mark. */
export const canCountersign = (u: Pick<UserRow, 'active' | 'email' | 'role' | 'employment'>): boolean => u.active && !!u.email && u.role !== 'payroll' && recordsTime(u);

/** Months approved in the last 60 days that the person is asked to confirm, newest first; none while a correction is undecided. */
export async function monthsToConfirm(db: DbClient, s: Session): Promise<Array<{ year: number; month: number }>> {
  if (trialOf(s.org)?.over) return [];
  const { rows } = await db.query<{ year: number; month: number }>(`select year, month from zt_periods p where org_id = $1 and user_id = $2 and approved_at > now() - interval '60 days' and ${unconfirmed('p')} order by year desc, month desc`, [s.org.id, s.user.id]);
  if (!rows.length) return rows;
  const asked = await listCorrections(db, s.org.id, [s.user.id], { status: 'open' });
  return rows.filter((m) => !asked.some((c) => touches(c, monthRange(m.year, m.month).from, monthRange(m.year, m.month).to)));
}

/** The person confirms their own approved month, exactly the approval they had in front of them. */
export async function countersign(db: DbClient, s: Session, actor: AuditActor, year: number, month: number, approvedAt: string): Promise<void> {
  await inTx(db, async (c) => {
    await lockUsers(c, [s.user.id]);
    const p = await getPeriod(c, s.org.id, s.user.id, year, month);
    if (!p || !isFrozenStatus(p.status) || !p.approved_at) throw new ApiError(409, 'Der Monat ist nicht mehr freigegeben. Bitte die Seite neu laden.');
    if (Date.parse(p.approved_at) !== Date.parse(approvedAt)) throw new ApiError(409, 'Der Monat wurde inzwischen neu freigegeben. Bitte die Seite neu laden und noch einmal prüfen.');
    if (countersignedAt(p)) return;
    if ((await listCorrections(c, s.org.id, [s.user.id], { ...monthRange(year, month), status: 'open' })).length) throw new ApiError(409, 'Für diesen Monat ist noch eine Korrektur beantragt. Bestätigen kannst du, sobald darüber entschieden ist.');
    await c.query(`update zt_periods set countersigned_at = now(), countersigned_ip = $2, countersigned_approval = approved_at, updated_at = now() where id = $1`, [p.id, actor.ip ?? null]);
    await audit(c, actor, s.org.id, 'period.countersign', 'period', p.id, null, { year, month, user_id: s.user.id, approved_at: p.approved_at });
  });
}
