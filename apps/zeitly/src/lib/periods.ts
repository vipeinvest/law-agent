import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { fmtDateTime, fmtMonth } from './format';
import { inTx, lockUsers } from './locks';
import { buildSnapshot, evaluateLive } from './period';
import { getPeriod, getTimer, getUser, isFrozenStatus, listProjects, PERIOD_COLS, type PeriodRow } from './repo';
import { compactSummary } from './snapshot';
import type { PeriodSummary } from '@/domain/types';
import { toISODate, monthRange } from '@/domain/time';

/** A running clock would later write into the month: it has to be stopped before the month is closed. */
async function assertNoRunningClock(db: DbClient, s: Session, userId: string, to: string): Promise<void> {
  const t = await getTimer(db, userId);
  if (!t || toISODate(t.started_at, s.org.time_zone) > to) return;
  throw new ApiError(409, `Es läuft noch eine Uhr seit ${fmtDateTime(t.started_at, s.org.time_zone)}. Bitte zuerst ausstempeln, dann kann der Monat abgeschlossen werden.`);
}

function assertComplete(summary: PeriodSummary): void {
  if (summary.violations.some((v) => v.code === 'ENTRY_OPEN' || v.code === 'ENTRY_OVERLAP')) throw new ApiError(400, 'Bitte zuerst offene oder überlappende Buchungen korrigieren.');
}

export async function submitPeriod(db: DbClient, s: Session, actor: AuditActor, year: number, month: number, note: string | null, targetUserId?: string): Promise<PeriodRow> {
  const userId = targetUserId && targetUserId !== s.user.id ? targetUserId : s.user.id;
  if (userId !== s.user.id && !hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const user = userId === s.user.id ? s.user : await getUser(db, s.org.id, userId);
  if (!user) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  const { to } = monthRange(year, month);
  const today = toISODate(new Date(), s.org.time_zone);
  if (today <= to && !hasRole(s.user, 'manager')) throw new ApiError(400, 'Der Monat kann erst nach seinem letzten Tag eingereicht werden.');
  return inTx(db, async (c) => {
    await lockUsers(c, [userId]);
    const existing = await getPeriod(c, s.org.id, userId, year, month);
    if (existing && isFrozenStatus(existing.status)) throw new ApiError(409, 'Der Monat ist bereits freigegeben.');
    if (existing && existing.status === 'submitted') throw new ApiError(409, 'Der Monat wurde bereits eingereicht.');
    await assertNoRunningClock(c, s, userId, to);
    const { summary } = await evaluateLive(c, s.org, user, year, month, existing, await listProjects(c, s.org.id, false));
    assertComplete(summary);
    const { rows } = await c.query<PeriodRow>(
      `insert into zt_periods (org_id, user_id, year, month, status, submitted_at, submitted_ip, submitted_by, balance_start, balance_end, summary, employee_note)
       values ($1,$2,$3,$4,'submitted', now(), $5, $6, $7, $8, $9, $10)
       on conflict (org_id, user_id, year, month) do update set status = 'submitted', submitted_at = now(), submitted_ip = excluded.submitted_ip, submitted_by = excluded.submitted_by, approved_by = null, approved_at = null, exported_at = null, snapshot = null, balance_start = excluded.balance_start, balance_end = excluded.balance_end, summary = excluded.summary, employee_note = excluded.employee_note, updated_at = now()
       returning ${PERIOD_COLS}`,
      [s.org.id, userId, year, month, actor.ip ?? null, s.user.id, summary.balanceStartMinutes, summary.balanceEndMinutes, JSON.stringify(compactSummary(summary)), note],
    );
    await c.query(`update zt_time_entries set status = 'submitted', updated_at = now() where org_id = $1 and user_id = $2 and date between $3 and $4 and deleted_at is null and status = 'open'`, [s.org.id, userId, summary.from, summary.to]);
    await audit(c, actor, s.org.id, 'period.submit', 'period', rows[0].id, existing, { year, month, user_id: userId, balanceEnd: summary.balanceEndMinutes, note });
    return rows[0];
  });
}

/** Closes the month: figures, contract, rules and names are stored with the approval and used from then on. */
export async function approvePeriod(db: DbClient, s: Session, actor: AuditActor, userId: string, year: number, month: number): Promise<PeriodRow> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const user = await getUser(db, s.org.id, userId);
  if (!user) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  if (user.id === s.user.id && !hasRole(s.user, 'admin')) throw new ApiError(403, 'Eigene Monate können nur von Admins freigegeben werden.');
  return inTx(db, async (c) => {
    await lockUsers(c, [userId]);
    const existing = await getPeriod(c, s.org.id, userId, year, month);
    if (existing && isFrozenStatus(existing.status)) throw new ApiError(409, 'Der Monat ist bereits freigegeben.');
    await assertNoRunningClock(c, s, userId, monthRange(year, month).to);
    // managers may approve directly (e.g. employee without own login): then there is no submission on record
    const evaluated = await evaluateLive(c, s.org, user, year, month, existing, await listProjects(c, s.org.id, false));
    const { summary } = evaluated;
    assertComplete(summary);
    const { rows } = await c.query<PeriodRow>(
      `insert into zt_periods (org_id, user_id, year, month, status, approved_by, approved_at, balance_start, balance_end, summary, snapshot)
       values ($1,$2,$3,$4,'approved', $5, now(), $6, $7, $8, $9)
       on conflict (org_id, user_id, year, month) do update set status = 'approved', approved_by = excluded.approved_by, approved_at = now(), exported_at = null, balance_start = excluded.balance_start, balance_end = excluded.balance_end, summary = excluded.summary, snapshot = excluded.snapshot, updated_at = now()
       returning ${PERIOD_COLS}`,
      [s.org.id, userId, year, month, s.user.id, summary.balanceStartMinutes, summary.balanceEndMinutes, JSON.stringify(compactSummary(summary)), JSON.stringify(buildSnapshot(evaluated, s.user.name))],
    );
    await c.query(`update zt_time_entries set status = 'approved', updated_at = now() where org_id = $1 and user_id = $2 and date between $3 and $4 and deleted_at is null`, [s.org.id, userId, summary.from, summary.to]);
    await audit(c, actor, s.org.id, 'period.approve', 'period', rows[0].id, existing, { year, month, user_id: userId, balanceEnd: summary.balanceEndMinutes });
    return rows[0];
  });
}

/** Opens a closed month for corrections. Submission and approval belonged to the old figures; they stay in the audit log only. */
export async function reopenPeriod(db: DbClient, s: Session, actor: AuditActor, userId: string, year: number, month: number, reason: string): Promise<PeriodRow> {
  if (!hasRole(s.user, 'admin')) throw new ApiError(403, 'Nur Admins können Monate wieder öffnen.');
  if (!reason.trim()) throw new ApiError(400, 'Bitte einen Grund angeben.');
  return inTx(db, async (c) => {
    await lockUsers(c, [userId]);
    const existing = await getPeriod(c, s.org.id, userId, year, month);
    if (!existing) throw new ApiError(404, 'Kein Monatsabschluss vorhanden.');
    if (existing.status === 'open' || existing.status === 'reopened') throw new ApiError(409, 'Der Monat ist bereits offen.');
    const { rows } = await c.query<PeriodRow>(
      `update zt_periods set status = 'reopened', submitted_at = null, submitted_ip = null, submitted_by = null, approved_by = null, approved_at = null, exported_at = null, snapshot = null, updated_at = now() where id = $1 returning ${PERIOD_COLS}`,
      [existing.id],
    );
    const { from, to } = monthRange(year, month);
    await c.query(`update zt_time_entries set status = 'open', updated_at = now() where org_id = $1 and user_id = $2 and date between $3 and $4 and deleted_at is null`, [s.org.id, userId, from, to]);
    await audit(c, actor, s.org.id, 'period.reopen', 'period', existing.id, existing, { reason, year, month, user_id: userId });
    return rows[0];
  });
}

/** Later months that are already closed: they keep their figures when this month is corrected. */
export async function laterClosedMonths(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<string[]> {
  const { rows } = await db.query<{ year: number; month: number }>(`select year, month from zt_periods where org_id = $1 and user_id = $2 and status in ('approved','exported') and (year * 100 + month) > $3 order by year, month`, [orgId, userId, year * 100 + month]);
  return rows.map((r) => fmtMonth(r.year, r.month));
}

export async function markExported(db: DbClient, s: Session, actor: AuditActor, year: number, month: number, userIds: string[]): Promise<number> {
  if (!hasRole(s.user, 'manager') && s.user.role !== 'payroll') throw new ApiError(403, 'Keine Berechtigung.');
  if (userIds.length === 0) return 0;
  const { rows } = await db.query<{ id: string }>(`update zt_periods set status = 'exported', exported_at = now(), updated_at = now() where org_id = $1 and year = $2 and month = $3 and status = 'approved' and user_id = any($4::uuid[]) returning id`, [s.org.id, year, month, userIds]);
  await audit(db, actor, s.org.id, 'period.export', 'period', null, null, { year, month, count: rows.length });
  return rows.length;
}
