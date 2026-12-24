import 'server-only';
import type { DbClient } from '@/db/client';
import { evaluatePeriod } from '@/domain/rules';
import type { Employment, OrgRules, PeriodSummary } from '@/domain/types';
import { addDays, monthRange } from '@/domain/time';
import { audit } from './audit';
import { inTx, lockUsers } from './locks';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { getPeriod, isFrozenStatus, listAbsences, listEntries, listProjects, PERIOD_COLS, toAbsence, toEntry, type PeriodRow, type ProjectRow } from './repo';
import { listShifts } from './repo-v2';
import { frozenEmployment, frozenProjects, monthKey, recordsChanged, restoreSummary, snapshotDifferences, type PeriodSnapshot, type SnapshotDifference } from './snapshot';

/** Who handed the month in: the employee (= confirmation) or a manager on their behalf; 'unknown' for old rows without a record. */
export interface Submission {
  by: 'employee' | 'employer' | 'unknown';
  name: string | null;
}

/**
 * One month of one person. For approved and exported months everything here – figures, contract, rules, names and
 * project labels – is what was approved; otherwise it is calculated from today's data. Pages, exports and the API
 * must use these fields instead of the current user or company record.
 */
export interface EvaluatedPeriod {
  summary: PeriodSummary;
  period: PeriodRow | null;
  projects: ProjectRow[];
  org: OrgRow;
  user: UserRow;
  employment: Employment;
  rules: OrgRules;
  submission: Submission | null;
  approverName: string | null;
  /** Records were changed after the employee confirmed them. */
  changedAfterSubmission: boolean;
  /** Set for months approved before snapshots existed whose recalculation gives other figures. */
  differences: SnapshotDifference[];
  /** Balance changes of earlier months that are not closed; stored with the approval (see openingBalance). */
  openMonths: Record<string, number>;
}

function prevMonth(y: number, m: number): [number, number] {
  return m === 1 ? [y - 1, 12] : [y, m - 1];
}
function nextMonth(y: number, m: number): [number, number] {
  return m === 12 ? [y + 1, 1] : [y, m + 1];
}
function ym(y: number, m: number): number {
  return y * 100 + m;
}

export interface OpeningBalance {
  minutes: number;
  /** Part of `minutes` that comes from changes to months before the last closed one. */
  correction: number;
  openMonths: Record<string, number>;
}

type ChainRow = Pick<PeriodRow, 'id' | 'year' | 'month' | 'status' | 'balance_start' | 'balance_end'> & { frozen: boolean; open_months: Record<string, number> | null };

/**
 * Starting balance of a month: opening balance of the account plus the change of every month before it.
 *  - closed months count with their approved change,
 *  - months in correction (reopened or submitted) and everything after the last closed month count live,
 *  - months that were never closed although a later one is keep the value the later approval was based on.
 * If a corrected month changes the sum, closed months in between keep their figures and the first month after them
 * carries the difference ("Korrektur Vormonate").
 * If records at the beginning were deleted after the retention period, the chain starts with the first month still there.
 */
export async function openingBalance(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number): Promise<OpeningBalance> {
  let rows = await chainRows(db, org.id, user.id, year, month);
  const missing = rows.filter((r) => isFrozenStatus(r.status) && !r.frozen);
  if (missing.length) {
    for (const r of missing) await ensureSnapshot(db, org, user, r.id);
    rows = await chainRows(db, org.id, user.id, year, month);
  }
  const emp = userEmployment(user, orgRules(org));
  const byMonth = new Map(rows.map((r) => [ym(r.year, r.month), r]));
  const closed = rows.filter((r) => isFrozenStatus(r.status));
  const last = closed.length ? closed[closed.length - 1] : null;
  const lastYm = last ? ym(last.year, last.month) : 0;
  const assumed: Record<string, number> = Object.assign({}, ...closed.map((r) => r.open_months ?? {}));
  const openMonths: Record<string, number> = {};
  let balance = emp.openingBalanceMinutes;
  let correction = 0;
  let [cy, cm] = startMonth(emp.startDate, user.created_at);
  const firstRow = rows.find((r) => r.status !== 'open');
  if (firstRow && ym(firstRow.year, firstRow.month) < ym(cy, cm)) [cy, cm] = [firstRow.year, firstRow.month];
  if (firstRow && historyDeleted([cy, cm], firstRow, lastYm, assumed)) {
    [cy, cm] = [firstRow.year, firstRow.month];
    balance = firstRow.balance_start;
  }
  let guard = 0;
  while (ym(cy, cm) < ym(year, month)) {
    const row = byMonth.get(ym(cy, cm));
    const key = monthKey(cy, cm);
    if (row && isFrozenStatus(row.status)) {
      balance += row.balance_end - row.balance_start;
    } else if (ym(cy, cm) < lastYm && row?.status !== 'reopened' && row?.status !== 'submitted') {
      openMonths[key] = assumed[key] ?? 0;
      balance += openMonths[key];
    } else {
      if (guard++ >= 120) break;
      openMonths[key] = (await evaluateMonth(db, org, user, cy, cm, 0)).balanceEndMinutes;
      balance += openMonths[key];
    }
    if (last && ym(cy, cm) === lastYm) correction = balance - last.balance_end;
    [cy, cm] = nextMonth(cy, cm);
  }
  const [py, pm] = prevMonth(year, month);
  return { minutes: balance, correction: last && lastYm === ym(py, pm) ? correction : 0, openMonths };
}

/** A closed month records every unclosed month before it, so a month with neither a row nor a record was closed and deleted later. */
function historyDeleted(start: [number, number], firstRow: ChainRow, lastYm: number, recorded: Record<string, number>): boolean {
  const first = ym(firstRow.year, firstRow.month);
  for (let [y, m] = start; ym(y, m) < first && ym(y, m) < lastYm; [y, m] = nextMonth(y, m)) if (!(monthKey(y, m) in recorded)) return true;
  return false;
}

async function chainRows(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<ChainRow[]> {
  const { rows } = await db.query<ChainRow>(
    `select id, year, month, status, balance_start, balance_end, snapshot is not null as frozen, snapshot->'openMonths' as open_months from zt_periods where org_id = $1 and user_id = $2 and (year * 100 + month) < $3 order by year, month`,
    [orgId, userId, ym(year, month)],
  );
  return rows;
}

function startMonth(startDate: string | undefined, createdAt: string): [number, number] {
  const d = startDate || createdAt.slice(0, 10);
  return [Number(d.slice(0, 4)), Number(d.slice(5, 7))];
}

export async function evaluateMonth(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number, balanceStartMinutes: number, now?: string): Promise<PeriodSummary> {
  const rules = orgRules(org);
  const employment = userEmployment(user, rules);
  const { from, to } = monthRange(year, month);
  const [entriesRows, absenceRows, shiftRows] = await Promise.all([listEntries(db, org.id, user.id, addDays(from, -14), addDays(to, 7)), listAbsences(db, org.id, user.id, addDays(from, -14), addDays(to, 7)), listShifts(db, org.id, addDays(from, -14), addDays(to, 7), user.id)]);
  const plannedMinutes: Record<string, number> = {};
  for (const sh of shiftRows) {
    if (sh.status !== 'published') continue;
    const [sh1, sm1] = sh.start_time.split(':').map(Number);
    const [eh1, em1] = sh.end_time.split(':').map(Number);
    let gross = eh1 * 60 + em1 - (sh1 * 60 + sm1);
    if (gross <= 0) gross += 1440;
    plannedMinutes[sh.date] = (plannedMinutes[sh.date] ?? 0) + Math.max(0, gross - sh.break_minutes);
  }
  return evaluatePeriod({
    plannedMinutes,
    userId: user.id,
    year,
    month,
    rules,
    employment,
    entries: entriesRows.map(toEntry),
    absences: absenceRows.map(toAbsence),
    balanceStartMinutes,
    now,
  });
}

export async function evaluateUserMonth(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number): Promise<EvaluatedPeriod> {
  const period = await getPeriod(db, org.id, user.id, year, month);
  const projects = await listProjects(db, org.id, false);
  if (period && isFrozenStatus(period.status)) {
    const snap = await ensureSnapshot(db, org, user, period.id);
    if (snap) return fromSnapshot(snap, period, org, user, projects);
  }
  return evaluateLive(db, org, user, year, month, period, projects);
}

/** The month calculated from today's data, whatever its status. */
export async function evaluateLive(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number, period: PeriodRow | null, projects: ProjectRow[]): Promise<EvaluatedPeriod> {
  const opening = await openingBalance(db, org, user, year, month);
  const summary = await evaluateMonth(db, org, user, year, month, opening.minutes);
  if (opening.correction) summary.balanceCorrectionMinutes = opening.correction;
  const rules = orgRules(org);
  const submission = await submissionOf(db, period);
  return {
    summary,
    period,
    projects,
    org,
    user,
    employment: userEmployment(user, rules),
    rules,
    submission,
    approverName: null,
    changedAfterSubmission: !!period && submission?.by === 'employee' && recordsChanged(period.summary, summary),
    differences: [],
    openMonths: opening.openMonths,
  };
}

function fromSnapshot(snap: PeriodSnapshot, period: PeriodRow, org: OrgRow, user: UserRow, projects: ProjectRow[]): EvaluatedPeriod {
  const labels = new Map(snap.projects.map((p) => [p.id, p]));
  const known = projects.map((p) => ({ ...p, ...labels.get(p.id) }));
  for (const p of snap.projects) if (!projects.some((x) => x.id === p.id)) known.push({ ...p, org_id: org.id, active: false });
  return {
    summary: snap.summary,
    period,
    projects: known,
    org: { ...org, ...snap.org, time_zone: snap.rules.timeZone },
    user: { ...user, ...snap.user, employment: snap.employment },
    employment: snap.employment,
    rules: snap.rules,
    submission: period.submitted_at ? { by: submittedBy(period), name: snap.submitterName } : null,
    approverName: snap.approverName,
    changedAfterSubmission: snap.changedAfterSubmission,
    differences: snap.differences ?? [],
    openMonths: snap.openMonths,
  };
}

function submittedBy(p: PeriodRow): Submission['by'] {
  if (!p.submitted_by) return 'unknown';
  return p.submitted_by === p.user_id ? 'employee' : 'employer';
}

async function submissionOf(db: DbClient, period: PeriodRow | null): Promise<Submission | null> {
  if (!period?.submitted_at) return null;
  return { by: submittedBy(period), name: await personName(db, period.submitted_by) };
}

async function personName(db: DbClient, id: string | null): Promise<string | null> {
  if (!id) return null;
  const { rows } = await db.query<{ name: string }>(`select name from zt_users where id = $1`, [id]);
  return rows[0]?.name ?? null;
}

/** The month as it is stored with an approval. */
export function buildSnapshot(e: EvaluatedPeriod, approverName: string | null): PeriodSnapshot {
  return {
    version: 1,
    origin: 'approval',
    frozenAt: new Date().toISOString(),
    org: { name: e.org.name, legal_name: e.org.legal_name, address: e.org.address, uid_number: e.org.uid_number },
    user: { name: e.user.name, email: e.user.email, personnel_no: e.user.personnel_no },
    employment: frozenEmployment(e.employment),
    rules: e.rules,
    projects: frozenProjects(e.projects, e.summary),
    submitterName: e.submission?.name ?? null,
    approverName,
    changedAfterSubmission: e.changedAfterSubmission,
    openMonths: e.openMonths,
    summary: { ...e.summary, days: e.summary.days.map((d) => ({ ...d, entries: d.entries.map((x) => ({ ...x, status: 'approved' as const })) })) },
  };
}

/**
 * Snapshot of a closed month. Months approved before snapshots existed get theirs here, once: stored figures and
 * balances stay as approved, only what was not stored then is taken from today's data, and figures that would come
 * out differently today are listed. Safe to call from several replicas at the same time.
 */
export async function ensureSnapshot(db: DbClient, org: OrgRow, user: UserRow, periodId: string): Promise<PeriodSnapshot | null> {
  const { rows } = await db.query<{ snapshot: PeriodSnapshot | null }>(`select snapshot from zt_periods where id = $1`, [periodId]);
  if (rows[0]?.snapshot) return rows[0].snapshot;
  return inTx(db, async (c) => {
    await lockUsers(c, [user.id]);
    const { rows: cur } = await c.query<PeriodRow & { snapshot: PeriodSnapshot | null }>(`select ${PERIOD_COLS}, snapshot from zt_periods where id = $1`, [periodId]);
    const p = cur[0];
    if (!p || !isFrozenStatus(p.status) || p.snapshot) return p?.snapshot ?? null;
    const live = await evaluateMonth(c, org, user, p.year, p.month, p.balance_start);
    const summary = restoreSummary(p.summary ?? {}, live, p.balance_start, p.balance_end);
    const rules = orgRules(org);
    const employment = userEmployment(user, rules);
    const { openMonths, expectedStart } = await assumedOpenMonths(c, org.id, user, employment, p);
    const differences = snapshotDifferences(summary, live);
    if (expectedStart !== p.balance_start) differences.push({ field: 'balanceStart', label: 'Saldo Vormonat', unit: 'min', stored: p.balance_start, recalculated: expectedStart });
    const snapshot: PeriodSnapshot = {
      ...buildSnapshot({ summary, period: p, projects: await listProjects(c, org.id, false), org, user, employment, rules, submission: await submissionOf(c, p), approverName: null, changedAfterSubmission: false, differences: [], openMonths }, await personName(c, p.approved_by)),
      origin: 'backfill',
      differences,
    };
    await c.query(`update zt_periods set snapshot = $2 where id = $1 and snapshot is null`, [p.id, JSON.stringify(snapshot)]);
    await audit(c, { id: null, email: 'system', ip: null }, org.id, 'period.backfill', 'period', p.id, null, { year: p.year, month: p.month, user_id: user.id, differences });
    return snapshot;
  });
}

/** For a month approved before snapshots existed: what the unclosed months before it must have added to its opening balance. */
async function assumedOpenMonths(db: DbClient, orgId: string, user: UserRow, emp: Employment, p: PeriodRow): Promise<{ openMonths: Record<string, number>; expectedStart: number }> {
  const before = (await chainRows(db, orgId, user.id, p.year, p.month)).filter((r) => isFrozenStatus(r.status));
  const prev = before[before.length - 1];
  const base = prev ? prev.balance_end : emp.openingBalanceMinutes;
  const openMonths: Record<string, number> = Object.assign({}, ...before.map((r) => r.open_months ?? {}));
  let [cy, cm] = prev ? nextMonth(prev.year, prev.month) : startMonth(emp.startDate, user.created_at);
  let lastGap: string | null = null;
  while (ym(cy, cm) < ym(p.year, p.month)) {
    lastGap = monthKey(cy, cm);
    openMonths[lastGap] = 0;
    [cy, cm] = nextMonth(cy, cm);
  }
  if (!lastGap) return { openMonths, expectedStart: base };
  openMonths[lastGap] = p.balance_start - base;
  return { openMonths, expectedStart: p.balance_start };
}

export { prevMonth };
