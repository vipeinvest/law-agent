import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { ABSENCE_LABELS, fmtDate, fmtDateTime, fmtMonth } from './format';
import { inTx, lockUsers } from './locks';
import { buildSnapshot, ensureSnapshot, evaluateLive, evaluateMonth, getTerms, monthDue, monthFingerprint, nextMonth } from './period';
import { getPeriod, getTimer, isFrozenStatus, listAbsences, listProjects, PERIOD_COLS, type PeriodRow, type TimerRow } from './repo';
import { keepReported } from './payroll-report';
import { compactSummary, snapshotDifferences, termsOf, type SnapshotDifference } from './snapshot';
import { appliedCorrections, listCorrections } from './correction-store';
import { missingOf, openRequests, reviewReasons } from './open-points';
import { listPendingShifts } from './repo-v2';
import { assertCanManage } from './team';
import type { PeriodSummary } from '@/domain/types';
import { isoWeekday, monthRange, toISODate } from '@/domain/time';

/** A running clock would later write into the month if it was started on or before the month's last day. */
export function clockBlocksMonth(t: Pick<TimerRow, 'started_at'> | null, year: number, month: number, timeZone: string): t is Pick<TimerRow, 'started_at'> {
  return !!t && toISODate(t.started_at, timeZone) <= monthRange(year, month).to;
}

async function assertNoRunningClock(db: DbClient, s: Session, userId: string, year: number, month: number): Promise<void> {
  const t = await getTimer(db, userId);
  if (!clockBlocksMonth(t, year, month, s.org.time_zone)) return;
  throw new ApiError(409, `Es läuft noch eine Uhr seit ${fmtDateTime(t.started_at, s.org.time_zone)}. Bitte zuerst ausstempeln, dann kann der Monat abgeschlossen werden.`);
}

/** An undecided request would leave the approved month and the person's absences contradicting each other. */
async function assertNoOpenRequest(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<void> {
  const { from, to } = monthRange(year, month);
  const r = (await listAbsences(db, orgId, userId, from, to)).find((a) => a.status === 'requested');
  if (!r) return;
  const when = r.date_from === r.date_to ? `am ${fmtDate(r.date_from)}` : `vom ${fmtDate(r.date_from)} bis ${fmtDate(r.date_to)}`;
  throw new ApiError(409, `Es gibt noch einen offenen Antrag (${ABSENCE_LABELS[r.type]}) ${when}. Bitte zuerst genehmigen oder ablehnen.`);
}

/** Deciding it afterwards would open the month again at once. */
async function assertNoOpenCorrection(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<void> {
  const open = await listCorrections(db, orgId, [userId], { ...monthRange(year, month), status: 'open' });
  if (open.length) throw new ApiError(409, 'Für diesen Monat gibt es noch einen offenen Korrekturantrag. Bitte zuerst übernehmen oder ablehnen.');
}

/** Once the month is closed, a changed shift could neither be published nor taken back. */
async function assertPlanPublished(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<void> {
  const { from, to } = monthRange(year, month);
  const within = (who: string, date: string) => who === userId && date >= from && date <= to;
  const x = (await listPendingShifts(db, orgId, from, to)).find((r) => r.published && (within(r.published.userId, r.published.date) || (!r.removed && within(r.user_id, r.date))));
  if (!x) return;
  throw new ApiError(409, `Im Dienstplan gibt es noch eine unveröffentlichte Änderung am ${fmtDate(within(x.published!.userId, x.published!.date) ? x.published!.date : x.date)}. Bitte zuerst veröffentlichen oder zurücknehmen.`);
}

function assertComplete(summary: PeriodSummary): void {
  if (summary.violations.some((v) => v.code === 'ENTRY_OPEN' || v.code === 'ENTRY_OVERLAP')) throw new ApiError(400, 'Bitte zuerst offene oder überlappende Buchungen korrigieren.');
}

export async function submitPeriod(db: DbClient, s: Session, actor: AuditActor, year: number, month: number, note: string | null, targetUserId?: string): Promise<PeriodRow> {
  const user = await assertCanManage(db, s, targetUserId);
  const userId = user.id;
  const { to } = monthRange(year, month);
  const today = toISODate(new Date(), s.org.time_zone);
  if (today <= to && !hasRole(s.user, 'manager')) throw new ApiError(400, 'Der Monat kann erst nach seinem letzten Tag eingereicht werden.');
  return inTx(db, async (c) => {
    await lockUsers(c, [userId]);
    const existing = await getPeriod(c, s.org.id, userId, year, month);
    if (existing && isFrozenStatus(existing.status)) throw new ApiError(409, 'Der Monat ist bereits freigegeben.');
    if (existing && existing.status === 'submitted') throw new ApiError(409, 'Der Monat wurde bereits eingereicht.');
    await assertNoRunningClock(c, s, userId, year, month);
    const evaluated = await evaluateLive(c, s.org, user, year, month, existing, await listProjects(c, s.org.id, false));
    if (!monthDue(evaluated)) throw new ApiError(400, 'In diesem Monat war keine Zeiterfassung aktiv, es gibt nichts einzureichen.');
    const { summary } = evaluated;
    assertComplete(summary);
    const missing = missingOf(evaluated, await openRequests(c, s.org.id, year, month));
    if (missing.length && !note?.trim()) throw new ApiError(422, `An ${missing.length} ${missing.length === 1 ? 'Tag' : 'Tagen'} fehlen Zeiten oder eine Abwesenheit. Bitte ergänzen oder in der Anmerkung kurz sagen, warum das passt.`, { missing });
    const { rows } = await c.query<PeriodRow>(
      `insert into zt_periods (org_id, user_id, year, month, status, submitted_at, submitted_ip, submitted_by, balance_start, balance_end, summary, employee_note)
       values ($1,$2,$3,$4,'submitted', now(), $5, $6, $7, $8, $9, $10)
       on conflict (org_id, user_id, year, month) do update set status = 'submitted', submitted_at = now(), submitted_ip = excluded.submitted_ip, submitted_by = excluded.submitted_by, approved_by = null, approved_at = null, exported_at = null, snapshot = null, balance_start = excluded.balance_start, balance_end = excluded.balance_end, summary = excluded.summary, employee_note = excluded.employee_note, updated_at = now()
       returning ${PERIOD_COLS}`,
      [s.org.id, userId, year, month, actor.ip ?? null, s.user.id, summary.balanceStartMinutes, summary.balanceEndMinutes, JSON.stringify({ ...compactSummary(summary), records: await monthFingerprint(c, s.org.id, userId, year, month) }), note],
    );
    await c.query(`update zt_time_entries set status = 'submitted', updated_at = now() where org_id = $1 and user_id = $2 and date between $3 and $4 and deleted_at is null and status = 'open'`, [s.org.id, userId, summary.from, summary.to]);
    await audit(c, actor, s.org.id, 'period.submit', 'period', rows[0].id, existing, { year, month, user_id: userId, balanceEnd: summary.balanceEndMinutes, note });
    return rows[0];
  });
}

/** Closes the month: figures, contract, rules and names are stored with the approval and used from then on. */
export async function approvePeriod(db: DbClient, s: Session, actor: AuditActor, userId: string, year: number, month: number, opts: { onlyClean?: boolean; /** part of taking over a correction: what the employee has to know about the confirmation from before */ correction?: { changed: boolean; recalculated: boolean } } = {}): Promise<PeriodRow> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const user = await assertCanManage(db, s, userId);
  if (user.id === s.user.id && !hasRole(s.user, 'admin')) throw new ApiError(403, 'Eigene Monate können nur von Admins freigegeben werden.');
  return inTx(db, async (c) => {
    await lockUsers(c, [userId]);
    const existing = await getPeriod(c, s.org.id, userId, year, month);
    if (existing && isFrozenStatus(existing.status)) throw new ApiError(409, 'Der Monat ist bereits freigegeben.');
    await assertNoRunningClock(c, s, userId, year, month);
    await assertNoOpenRequest(c, s.org.id, userId, year, month);
    if (!opts.correction) await assertNoOpenCorrection(c, s.org.id, userId, year, month);
    await assertPlanPublished(c, s.org.id, userId, year, month);
    // managers may approve directly (e.g. employee without own login): then there is no submission on record
    const evaluated = await evaluateLive(c, s.org, user, year, month, existing, await listProjects(c, s.org.id, false));
    if (opts.correction && evaluated.submission?.by === 'employee') {
      evaluated.changedAfterSubmission ||= opts.correction.changed;
      evaluated.recalculatedAfterSubmission ||= opts.correction.recalculated;
    }
    const { summary } = evaluated;
    assertComplete(summary);
    if (opts.onlyClean) {
      if (existing?.status !== 'submitted') throw new ApiError(409, 'Der Monat ist nicht mehr eingereicht.');
      const reasons = reviewReasons(evaluated, missingOf(evaluated, []));
      if (reasons.length) throw new ApiError(409, `Bitte einzeln prüfen: ${reasons.join(', ')}.`);
    }
    const snapshot = { ...buildSnapshot(evaluated, s.user.name), corrections: await appliedCorrections(c, s.org.id, userId, summary.from, summary.to, evaluated.projects) };
    const { rows } = await c.query<PeriodRow>(
      `insert into zt_periods (org_id, user_id, year, month, status, approved_by, approved_at, balance_start, balance_end, summary, snapshot)
       values ($1,$2,$3,$4,'approved', $5, now(), $6, $7, $8, $9)
       on conflict (org_id, user_id, year, month) do update set status = 'approved', approved_by = excluded.approved_by, approved_at = now(), exported_at = null, balance_start = excluded.balance_start, balance_end = excluded.balance_end, summary = excluded.summary, snapshot = excluded.snapshot, terms = null, updated_at = now()
       returning ${PERIOD_COLS}`,
      [s.org.id, userId, year, month, s.user.id, summary.balanceStartMinutes, summary.balanceEndMinutes, JSON.stringify(compactSummary(summary)), JSON.stringify(snapshot)],
    );
    await c.query(`update zt_time_entries set status = 'approved', updated_at = now() where org_id = $1 and user_id = $2 and date between $3 and $4 and deleted_at is null`, [s.org.id, userId, summary.from, summary.to]);
    await audit(c, actor, s.org.id, 'period.approve', 'period', rows[0].id, existing, { year, month, user_id: userId, balanceEnd: summary.balanceEndMinutes });
    return rows[0];
  });
}

export interface MonthRef {
  userId: string;
  year: number;
  month: number;
}

/** Approves the submitted months in which nothing stands out, each checked again; the others stay as they are, with the reason. Own months are left to a single decision. */
export async function approveClean(db: DbClient, s: Session, actor: AuditActor, items: MonthRef[]): Promise<Array<MonthRef & { error?: string }>> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const out: Array<MonthRef & { error?: string }> = [];
  // earlier months first: later ones start with their balance
  for (const x of [...items].sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month))) {
    try {
      if (x.userId === s.user.id) throw new ApiError(403, 'Eigener Monat.');
      await approvePeriod(db, s, actor, x.userId, x.year, x.month, { onlyClean: true });
      out.push(x);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      out.push({ ...x, error: e.message });
    }
  }
  return out;
}

/**
 * Opens a closed month for corrections. Submission and approval belonged to the old figures; they stay in the audit
 * log only. Contract and rules of the approval go on applying ('keep') unless the admin wants today's ('today').
 */
export async function reopenPeriod(db: DbClient, s: Session, actor: AuditActor, userId: string, year: number, month: number, reason: string, use: 'keep' | 'today' = 'keep'): Promise<PeriodRow> {
  if (!hasRole(s.user, 'admin')) throw new ApiError(403, 'Nur Admins können Monate wieder öffnen.');
  if (!reason.trim()) throw new ApiError(400, 'Bitte einen Grund angeben.');
  const user = await assertCanManage(db, s, userId);
  return inTx(db, async (c) => {
    await lockUsers(c, [userId]);
    const existing = await getPeriod(c, s.org.id, userId, year, month);
    if (!existing) throw new ApiError(404, 'Kein Monatsabschluss vorhanden.');
    if (existing.status === 'open' || existing.status === 'reopened') throw new ApiError(409, 'Der Monat ist bereits offen.');
    const snap = isFrozenStatus(existing.status) ? await ensureSnapshot(c, s.org, user, existing.id) : null;
    if (snap) await keepReported(c, s.org.id, existing, snap.summary);
    const terms = use === 'today' ? null : snap ? termsOf(snap) : await getTerms(c, existing);
    const { rows } = await c.query<PeriodRow>(
      `update zt_periods set status = 'reopened', submitted_at = null, submitted_ip = null, submitted_by = null, approved_by = null, approved_at = null, exported_at = null, snapshot = null, terms = $2, updated_at = now() where id = $1 returning ${PERIOD_COLS}`,
      [existing.id, terms && JSON.stringify(terms)],
    );
    const { from, to } = monthRange(year, month);
    await c.query(`update zt_time_entries set status = 'open', updated_at = now() where org_id = $1 and user_id = $2 and date between $3 and $4 and deleted_at is null`, [s.org.id, userId, from, to]);
    await audit(c, actor, s.org.id, 'period.reopen', 'period', existing.id, existing, { reason, year, month, user_id: userId, terms: terms ? 'approval' : 'today' });
    return rows[0];
  });
}

export interface ReopenPreview {
  laterClosed: string[];
  /** The next month is closed too, and holds the overtime of the week that begins in this one. */
  sharedWeek?: string;
  /**
   * How the approved figures change by reopening alone, set only when they do: `kept` with contract and rules of the
   * approval (null = not on record), `today` with the current ones.
   */
  terms?: { kept: SnapshotDifference[] | null; today: SnapshotDifference[] };
}

/** What an admin should know before reopening a month. */
export async function reopenPreview(db: DbClient, s: Session, userId: string, year: number, month: number): Promise<ReopenPreview> {
  const user = await assertCanManage(db, s, userId);
  const laterClosed = await laterClosedMonths(db, s.org.id, userId, year, month);
  const next = fmtMonth(...nextMonth(year, month));
  const shared = laterClosed.includes(next) && isoWeekday(monthRange(year, month).to) !== 7 ? { sharedWeek: next } : {};
  const period = await getPeriod(db, s.org.id, userId, year, month);
  const snap = period && isFrozenStatus(period.status) ? await ensureSnapshot(db, s.org, user, period.id) : null;
  if (!snap) return { laterClosed, ...shared };
  const start = snap.summary.balanceStartMinutes;
  const own = termsOf(snap);
  const kept = own && snapshotDifferences(snap.summary, await evaluateMonth(db, s.org, user, year, month, start, own));
  const today = snapshotDifferences(snap.summary, await evaluateMonth(db, s.org, user, year, month, start, null));
  return kept?.length || today.length ? { laterClosed, ...shared, terms: { kept, today } } : { laterClosed, ...shared };
}

/** Later months that are already closed: they keep their figures when this month is corrected. */
export async function laterClosedMonths(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<string[]> {
  const { rows } = await db.query<{ year: number; month: number }>(`select year, month from zt_periods where org_id = $1 and user_id = $2 and status in ('approved','exported') and (year * 100 + month) > $3 order by year, month`, [orgId, userId, year * 100 + month]);
  return rows.map((r) => fmtMonth(r.year, r.month));
}
