import 'server-only';
import type { DbClient } from '@/db/client';
import type { PeriodSnapshot } from './snapshot';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { payrollCodes, wageLabel, wageValues } from './export/wages';
import { fmtMonth } from './format';
import { inTx, lockUsers } from './locks';
import { reportPayItems, type ReportedItems } from './pay-items';
import { ensureSnapshot } from './period';
import { PERIOD_COLS, visibleUsers, type PeriodRow } from './repo';
import { byName } from '@/domain/by-name';

/**
 * What payroll was told about a month: hours and days per wage type, kept whenever a month is marked as exported.
 * When such a month is corrected later, payroll needs the difference to these figures, not the whole month again.
 */
export async function insertReport(db: DbClient, orgId: string, period: Pick<PeriodRow, 'user_id' | 'year' | 'month'>, { summary, employment }: Pick<PeriodSnapshot, 'summary' | 'employment'>, by: string | null, at: string | null = null): Promise<void> {
  const figures = Object.fromEntries(Object.entries(wageValues(summary, employment)).filter(([, v]) => v));
  await db.query(`insert into zt_payroll_reports (org_id, user_id, year, month, figures, reported_by, reported_at) values ($1,$2,$3,$4,$5,$6, coalesce($7::timestamptz, now()))`, [orgId, period.user_id, period.year, period.month, JSON.stringify(figures), by, at]);
}

/** Months exported before the figures were kept: they are taken from the approval that is about to be opened. Files of that time held overtime of all-in contracts, too. */
export async function keepReported(db: DbClient, orgId: string, period: PeriodRow, snap: PeriodSnapshot): Promise<void> {
  if (period.status !== 'exported') return;
  const { rows } = await db.query(`select 1 from zt_payroll_reports where org_id = $1 and user_id = $2 and year = $3 and month = $4 limit 1`, [orgId, period.user_id, period.year, period.month]);
  if (!rows.length) await insertReport(db, orgId, period, { summary: snap.summary, employment: { ...snap.employment, allIn: false, earlier: undefined } }, null, period.exported_at);
}

export interface WageDifference {
  code: string;
  label: string;
  unit: 'Stunden' | 'Tage';
  before: number;
  after: number;
  difference: number;
}
export interface CorrectedMonth {
  id: string;
  approvedAt: string;
  userId: string;
  pn: string;
  name: string;
  year: number;
  month: number;
  /** Empty when the change does not matter for payroll, e.g. another project. */
  rows: WageDifference[];
}
export interface PayrollCorrections {
  /** Approved again, with other figures than payroll has. */
  months: CorrectedMonth[];
  /** Opened again and not approved yet. */
  waiting: Array<{ userId: string; name: string; year: number; month: number }>;
}

/** Files for a month that payroll has already hold the whole month and the difference: only one of them may be booked. */
export function onceOnly(corrected: CorrectedMonth[], run: { year: number; month: number }): string | null {
  if (!corrected.some((m) => m.rows.length && m.year === run.year && m.month === run.month)) return null;
  return `${fmtMonth(run.year, run.month)} wurde schon gemeldet und danach geändert. Für diesen Monat gibt es deshalb die neuen Gesamtwerte und die Differenz: bitte nur eines von beiden übernehmen.`;
}

/** Months that payroll was told about and that were corrected since. */
export async function payrollCorrections(db: DbClient, s: Session, userIds?: string[]): Promise<PayrollCorrections> {
  const users = (await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => !userIds || userIds.includes(u.id));
  const { rows } = await db.query<PeriodRow & { figures: Record<string, number> }>(
    `select ${PERIOD_COLS.split(', ').map((c) => `p.${c}`).join(', ')}, r.figures
       from (select distinct on (user_id, year, month) user_id, year, month, figures from zt_payroll_reports where org_id = $1 and user_id = any($2::uuid[]) order by user_id, year, month, id desc) r
       join zt_periods p on p.org_id = $1 and p.user_id = r.user_id and p.year = r.year and p.month = r.month
      where p.status <> 'exported' order by p.year, p.month`,
    [s.org.id, users.map((u) => u.id)],
  );
  const codes = payrollCodes(s.org);
  const out: PayrollCorrections = { months: [], waiting: [] };
  for (const p of rows) {
    const user = users.find((u) => u.id === p.user_id)!;
    if (p.status !== 'approved') {
      out.waiting.push({ userId: user.id, name: user.name, year: p.year, month: p.month });
      continue;
    }
    const snap = (await ensureSnapshot(db, s.org, user, p.id))!;
    const now = wageValues(snap.summary, snap.employment);
    out.months.push({
      id: p.id,
      approvedAt: p.approved_at!,
      userId: user.id,
      pn: snap.user.personnel_no || '',
      name: snap.user.name,
      year: p.year,
      month: p.month,
      // the balance of a corrected month arrives in the next open one by itself
      rows: Object.entries(codes)
        .filter(([k]) => k !== 'balanceEnd' && (p.figures[k] ?? 0) !== (now[k] ?? 0))
        .map(([k, c]) => ({ code: c.code, label: wageLabel(k, c.label, snap.rules.travelCountsAsWork), unit: c.unit === 'h' ? 'Stunden' : 'Tage', before: p.figures[k] ?? 0, after: now[k] ?? 0, difference: Math.round(((now[k] ?? 0) - (p.figures[k] ?? 0)) * 100) / 100 })),
    });
  }
  out.months.sort(byName);
  return out;
}

/** An approval as it was when the files were made. */
export interface ReportedPeriod {
  id: string;
  approvedAt: string;
}

/**
 * Marks these approvals as handed over to payroll and keeps their figures. A month that was approved anew since the
 * files were made is left out: payroll does not have its figures yet. `items` are the pay items the files held.
 */
export async function markExported(db: DbClient, s: Session, actor: AuditActor, run: { year: number; month: number }, periods: ReportedPeriod[], items: string[] = []): Promise<{ count: number; skipped: number } & Partial<ReportedItems>> {
  if (!hasRole(s.user, 'manager') && s.user.role !== 'payroll') throw new ApiError(403, 'Keine Berechtigung.');
  const users = new Map((await visibleUsers(db, s.user, { includeInactive: true })).map((u) => [u.id, u]));
  return inTx(db, async (c) => {
    const find = async () => (await c.query<PeriodRow>(`select ${PERIOD_COLS} from zt_periods where org_id = $1 and id = any($2::uuid[]) and user_id = any($3::uuid[])`, [s.org.id, periods.map((p) => p.id), [...users.keys()]])).rows;
    await lockUsers(c, (await find()).map((p) => p.user_id));
    const same = (p: PeriodRow) => p.status === 'approved' && periods.some((x) => x.id === p.id && Date.parse(x.approvedAt) === Date.parse(p.approved_at!));
    const found = await find();
    const ready = found.filter(same);
    for (const p of ready) {
      const snap = await ensureSnapshot(c, s.org, users.get(p.user_id)!, p.id);
      await insertReport(c, s.org.id, p, snap!, s.user.id);
      await c.query(`update zt_periods set status = 'exported', exported_at = now(), updated_at = now() where id = $1`, [p.id]);
    }
    const told = await reportPayItems(c, s, items);
    if (ready.length + told.items) await audit(c, actor, s.org.id, 'period.export', 'period', null, null, { year: run.year, month: run.month, count: ready.length, corrected: ready.filter((p) => p.year !== run.year || p.month !== run.month).length, ...(told.items && { items: told.items }) });
    return { count: ready.length, skipped: found.filter((p) => p.status !== 'exported').length - ready.length, ...(items.length && told) };
  });
}
