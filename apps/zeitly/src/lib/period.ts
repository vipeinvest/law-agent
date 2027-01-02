import 'server-only';
import type { ExtraWeek } from '@/domain/extra-hours';
import type { DbClient } from '@/db/client';
import { payable } from './export/wages';
import { evaluatePeriod, MAKE_UP_WINDOW_DAYS } from '@/domain/rules';
import type { Employment, OrgRules, PeriodSummary } from '@/domain/types';
import { holidayMap } from '@/domain/holidays';
import { addDays, eachDay, monthRange, weekStart } from '@/domain/time';
import { audit } from './audit';
import { perPerson } from './batch';
import { inTx, lockUsers } from './locks';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { getPeriod, isFrozenStatus, listAbsences, listEntries, listProjects, PERIOD_COLS, toAbsence, toEntry, type PeriodRow, type ProjectRow, type AbsenceRow } from './repo';
import { listPublishedShifts, type ShiftRow } from './repo-v2';
import { changesSince, frozenEmployment, frozenProjects, monthKey, recordsFingerprint, restoreSummary, snapshotDifferences, type PeriodSnapshot, type PeriodTerms, type SnapshotDifference } from './snapshot';
import type { AppliedCorrection } from './correction-store';
import { accountEntries } from './account-entries';
import { contractIn } from '@/domain/stays';
import { contractOn } from '@/domain/contract';
import { paidOut, paysHoliday } from '@/domain/settlement';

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
  /** Bookings or absences were changed after the employee confirmed them. */
  changedAfterSubmission: boolean;
  /** Target hours or credits come out differently since the confirmation, because contract, roster or rules changed. */
  recalculatedAfterSubmission: boolean;
  /** Reopened month that is still calculated with contract and rules of its earlier approval. */
  keptTerms: boolean;
  /** Set for months approved before snapshots existed whose recalculation gives other figures. */
  differences: SnapshotDifference[];
  /** Changes made on request after the month had been closed or submitted. */
  corrections: AppliedCorrection[];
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
  /** Balance at the start of every month the calculation went through ("2026-09" → 120). */
  starts: Record<string, number>;
}

type ChainRow = Pick<PeriodRow, 'id' | 'year' | 'month' | 'status' | 'balance_start' | 'balance_end'> & { frozen: boolean; open_months: Record<string, number> | null; terms: PeriodTerms | null };

/** Start of the time account after the retention run deleted the months before (zt_users.history_cut). */
export interface HistoryCut {
  year: number;
  month: number;
  /** Balance at the start of that month … */
  balance: number;
  /** … calculated with this opening balance of the account; a later correction of it still counts. */
  openingBalance: number | null;
}

const cutOf = perPerson((db, ids: string[]) => db.query<{ id: string; history_cut: HistoryCut | null }>(`select id, history_cut from zt_users where id = any($1::uuid[])`, [ids]).then((r) => r.rows), (u) => u.id);
async function historyCut(db: DbClient, userId: string): Promise<HistoryCut | null> {
  return (await cutOf(db, userId))[0]?.history_cut ?? null;
}

/** What was deleted may belong to an earlier time with the company, which has an account of its own. */
const cutCounts = (emp: Employment, cut: HistoryCut | null): cut is HistoryCut => {
  if (!cut) return false;
  const month = monthKey(cut.year, cut.month);
  return !(emp.stays?.length || emp.former || emp.besides?.length) || (month >= (emp.startDate ?? '').slice(0, 7) && (!emp.former || month <= emp.endDate!.slice(0, 7)));
};

/** First month of the time account and the balance it starts with. */
function accountStart(emp: Employment, createdAt: string, cut: HistoryCut | null): { start: [number, number]; balance: number } {
  if (cutCounts(emp, cut)) return { start: [cut.year, cut.month], balance: cut.balance + emp.openingBalanceMinutes - (cut.openingBalance ?? 0) };
  return { start: yearMonthOf(accountFrom(emp, createdAt)), balance: emp.openingBalanceMinutes };
}

/** First day on which somebody has to record time. */
export function accountFrom(emp: Employment, createdAt: string): string {
  // nobody has an account before they were hired, whatever the setting says
  return emp.trackingStart && emp.trackingStart > (emp.startDate ?? '') ? emp.trackingStart : emp.startDate || createdAt.slice(0, 10);
}

/** Whether a month has to be handed in: something is booked, or the person had to record time in it. */
export function monthDue(e: Pick<EvaluatedPeriod, 'summary' | 'employment' | 'user'>): boolean {
  if (e.summary.days.some((d) => d.entries.length)) return true;
  return hadToRecord(e.employment, e.user, e.summary.from, e.summary.to);
}
/** Whether somebody had to record time on any of the days from..to. */
export function hadToRecord(emp: Employment, user: Pick<UserRow, 'role' | 'created_at'>, from: string, to: string): boolean {
  if (emp.recordsTime === false || user.role === 'payroll') return false;
  return accountFrom(emp, user.created_at) <= to && (emp.endDate ?? '9999') >= from;
}

/**
 * Starting balance of a month: opening balance of the account plus the change of every month before it.
 *  - closed months count with their approved change,
 *  - months in correction (reopened or submitted) and everything after the last closed month count live,
 *  - months that were never closed although a later one is keep the value the later approval was based on.
 * If a corrected month changes the sum, closed months in between keep their figures and the first month after them
 * carries the difference ("Korrektur Vormonate").
 * A person with a set first day of the time account (trackingStart) starts there with the opening balance, also when
 * earlier months were closed.
 * If records at the beginning were deleted after the retention period, the chain starts where the retention run cut it.
 */
export async function openingBalance(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number, /** month whose account is meant, where somebody was with the company before */ of = monthKey(year, month)): Promise<OpeningBalance> {
  let rows = await chainRows(db, org.id, user.id, year, month);
  const missing = rows.filter((r) => isFrozenStatus(r.status) && !r.frozen);
  if (missing.length) {
    for (const r of missing) await ensureSnapshot(db, org, user, r.id);
    rows = await chainRows(db, org.id, user.id, year, month);
  }
  const all = userEmployment(user, orgRules(org));
  const emp = contractIn(all, of);
  if (all.stays?.length) rows = rows.filter((r) => monthKey(r.year, r.month) >= (emp.startDate ?? '').slice(0, 7));
  const byMonth = new Map(rows.map((r) => [ym(r.year, r.month), r]));
  const closed = rows.filter((r) => isFrozenStatus(r.status));
  const last = closed.length ? closed[closed.length - 1] : null;
  const lastYm = last ? ym(last.year, last.month) : 0;
  const assumed: Record<string, number> = Object.assign({}, ...closed.map((r) => r.open_months ?? {}));
  const openMonths: Record<string, number> = {};
  const starts: Record<string, number> = {};
  const cut = await historyCut(db, user.id);
  const account = accountStart(emp, user.created_at, cut);
  let balance = account.balance;
  let correction = 0;
  let [cy, cm] = account.start;
  const firstRow = rows.find((r) => r.status !== 'open');
  const fixedStart = !!emp.trackingStart && ym(cy, cm) <= ym(year, month);
  if (!cut && !fixedStart && firstRow && ym(firstRow.year, firstRow.month) < ym(cy, cm)) [cy, cm] = [firstRow.year, firstRow.month];
  let guard = 0;
  while (ym(cy, cm) < ym(year, month)) {
    const row = byMonth.get(ym(cy, cm));
    const key = monthKey(cy, cm);
    starts[key] = balance;
    if (row && isFrozenStatus(row.status)) {
      balance += row.balance_end - row.balance_start;
    } else if (ym(cy, cm) < lastYm && row?.status !== 'reopened' && row?.status !== 'submitted') {
      openMonths[key] = assumed[key] ?? 0;
      balance += openMonths[key];
    } else {
      if (guard++ >= 120) break;
      openMonths[key] = (await evaluateMonth(db, org, user, cy, cm, 0, row?.terms ?? null, { average: false })).balanceEndMinutes;
      balance += openMonths[key];
    }
    if (last && ym(cy, cm) === lastYm) correction = balance - last.balance_end;
    [cy, cm] = nextMonth(cy, cm);
  }
  starts[monthKey(year, month)] = balance;
  const [py, pm] = prevMonth(year, month);
  return { minutes: balance, correction: last && lastYm === ym(py, pm) ? correction : 0, openMonths, starts };
}

const lastClosed = perPerson(
  (db, ids: string[], orgId: string) => db.query<{ user_id: string; year: number; month: number }>(`select distinct on (user_id) user_id, year, month from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and status in ('approved','exported') order by user_id, year desc, month desc`, [orgId, ids]).then((r) => r.rows),
  (p) => p.user_id,
);
/** Whether a month after this one is closed. */
export async function laterClosed(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<boolean> {
  const [last] = await lastClosed(db, userId, orgId);
  return !!last && ym(last.year, last.month) > ym(year, month);
}

/**
 * Balance at the start of a month as the later months use it, i.e. including what closed months after it assumed
 * about unclosed ones before it.
 */
export async function balanceAtStart(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number): Promise<number> {
  const [last] = await lastClosed(db, user.id, org.id);
  const after = last ? nextMonth(last.year, last.month) : null;
  const [y, m] = after && ym(...after) > ym(year, month) ? after : [year, month];
  const all = userEmployment(user, orgRules(org));
  const then = contractIn(all, monthKey(year, month));
  // the account of an earlier time with the company ends with it
  const end = then === all || !then.endDate ? null : nextMonth(...yearMonthOf(then.endDate));
  const { starts, minutes } = await openingBalance(db, org, user, ...(end && ym(...end) < ym(y, m) ? end : ([y, m] as [number, number])), monthKey(year, month));
  return starts[monthKey(year, month)] ?? minutes;
}

/** Months of the account that count only once they are approved, because a later month is closed already. */
export async function unapprovedBefore(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number): Promise<Array<[number, number]>> {
  const emp = contractIn(userEmployment(user, orgRules(org)), monthKey(year, month));
  if (cutCounts(emp, await historyCut(db, user.id))) return [];
  const rows = await chainRows(db, org.id, user.id, year, month);
  const closed = rows.filter((r) => isFrozenStatus(r.status)).map((r) => ym(r.year, r.month));
  const out: Array<[number, number]> = [];
  let [cy, cm] = accountStart(emp, user.created_at, null).start;
  for (; closed.length && ym(cy, cm) < closed[closed.length - 1]; [cy, cm] = nextMonth(cy, cm)) if (!closed.includes(ym(cy, cm))) out.push([cy, cm]);
  return out;
}

const chainOf = perPerson(async (db, ids: string[], orgId: string, before: number) => {
  const { rows } = await db.query<ChainRow & { user_id: string }>(
    `select id, user_id, year, month, status, balance_start, balance_end, snapshot is not null as frozen, snapshot->'openMonths' as open_months, terms from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and (year * 100 + month) < $3 order by year, month`,
    [orgId, ids, before],
  );
  return rows;
}, (p) => p.user_id);
function chainRows(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<ChainRow[]> {
  return chainOf(db, userId, orgId, ym(year, month));
}

function yearMonthOf(d: string): [number, number] {
  return [Number(d.slice(0, 4)), Number(d.slice(5, 7))];
}

/** Today's rules and contract for a month; for one of an earlier time with the company the contract of that time. */
export function termsToday(org: OrgRow, user: UserRow, year: number, month: number): PeriodTerms {
  const rules = orgRules(org);
  return { rules, employment: contractIn(userEmployment(user, rules), monthKey(year, month)) };
}

/** Net minutes of a shift; an end before the start is on the next day. */
export function shiftMinutes(start: string, end: string, breakMinutes: number): number {
  const [h1, m1] = start.split(':').map(Number);
  const [h2, m2] = end.split(':').map(Number);
  let gross = h2 * 60 + m2 - (h1 * 60 + m1);
  if (gross <= 0) gross += 1440;
  return Math.max(0, gross - breakMinutes);
}

/** Net minutes per day of one person's published shifts, and of those that somebody else took over while the person was away. */
export function plannedByDay(shifts: ShiftRow[], absences: AbsenceRow[]): Record<string, number> {
  const planned: Record<string, number> = {};
  for (const sh of shifts) planned[sh.date] = (planned[sh.date] ?? 0) + shiftMinutes(sh.start_time, sh.end_time, sh.break_minutes);
  for (const c of absences.flatMap((a) => (a.status === 'approved' ? (a.covered ?? []) : []))) if (!shifts.some((sh) => sh.id === c.shift)) planned[c.date] = (planned[c.date] ?? 0) + c.minutes;
  return planned;
}

const periodBefore = perPerson(
  (db, ids: string[], orgId: string, year: number, month: number) => db.query<{ user_id: string; status: PeriodRow['status']; terms: PeriodTerms | null; days: PeriodSummary['days'] | null }>(`select user_id, status, terms, snapshot->'summary'->'days' as days from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and year = $3 and month = $4`, [orgId, ids, year, month]).then((r) => r.rows),
  (p) => p.user_id,
);
/** What the month before pays for work on public holidays in the week that both months share; see EvaluateInput. `opened`: as if that month were open, with these terms. */
async function holidayPayBefore(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number, opened?: { terms: PeriodTerms | null }): Promise<Record<string, number> | undefined> {
  const { from } = monthRange(year, month);
  if (weekStart(from) === from) return undefined;
  const all = holidayMap([year - 1, year]);
  const dates = Array.from(eachDay(weekStart(from), addDays(from, -1))).filter((d) => all.get(d)?.statutory);
  if (!dates.length) return undefined;
  const [row] = opened ? [{ status: 'reopened' as const, terms: opened.terms, days: null }] : await periodBefore(db, user.id, org.id, ...prevMonth(year, month));
  if (row && isFrozenStatus(row.status)) return Object.fromEntries(dates.map((d) => [d, row.days?.find((x) => x.date === d)?.holidayPaidMinutes ?? 0]));
  const { rules, employment } = row?.terms ?? termsToday(org, user, ...prevMonth(year, month));
  if (!dates.some((d) => paysHoliday(rules, employment.holidayRule, contractOn(employment, d).allIn, d))) return Object.fromEntries(dates.map((d) => [d, 0]));
  // by the contract of that month, as its approval will do
  const { days } = await evaluateMonth(db, org, user, ...prevMonth(year, month), 0, row?.terms ?? null, { average: false });
  return Object.fromEntries(dates.map((d) => [d, days.find((x) => x.date === d)?.holidayPaidMinutes ?? 0]));
}

/**
 * Calculates a month with the given contract and rules, or with today's when there are none.
 * `until` leaves out bookings from that day on; `requested` counts time off that was asked for as granted; `before`
 * takes the month before as open, with these terms.
 */
export async function evaluateMonth(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number, balanceStartMinutes: number, terms: PeriodTerms | null, opts: { average?: boolean; extraWeeks?: boolean; until?: string; requested?: boolean; before?: { terms: PeriodTerms | null } } = {}): Promise<ReturnType<typeof evaluatePeriod>> {
  const { rules, employment } = terms ?? termsToday(org, user, year, month);
  const { from, to } = monthRange(year, month);
  // the average over 17 weeks looks back further than everything else
  const since = addDays(from, opts.average === false ? -14 : -126);
  // a short rest after a split shift may be made up for weeks later
  const until = addDays(to, employment.splitRest ? MAKE_UP_WINDOW_DAYS : 7);
  const [account, before, entriesRows, absenceRows, shiftRows] = await Promise.all([accountEntries(db, org.id, user.id, year, month), holidayPayBefore(db, org, user, year, month, opts.before), listEntries(db, org.id, user.id, since, until), listAbsences(db, org.id, user.id, since, addDays(to, 7)), listPublishedShifts(db, org.id, addDays(from, -14), addDays(to, 7), user.id)]);
  const plannedMinutes = plannedByDay(shiftRows, absenceRows);
  return evaluatePeriod({
    plannedMinutes,
    userId: user.id,
    year,
    month,
    rules,
    employment,
    entries: entriesRows.filter((e) => !opts.until || e.date < opts.until).map(toEntry),
    absences: absenceRows.map((a) => toAbsence(opts.requested && a.type === 'time_comp' && a.status === 'requested' ? { ...a, status: 'approved' } : a)),
    balanceStartMinutes,
    extraWeeks: opts.extraWeeks,
    holidayPayBefore: before,
    ...account,
  });
}

const partTime = (s: Pick<PeriodSummary, 'mehrarbeitMinutes' | 'differenceMinutes'>): number => s.mehrarbeitMinutes - (s.differenceMinutes ?? 0);
/** The weeks of part-time work that end in a month, by the contract and rules the month was or will be approved with, what of their extra hours is paid, and credit paid out by hand next to the overtime that was kept as time. `uncounted`: extra hours of an approved month that its approval did not show yet. */
export async function extraWeeksOf(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number): Promise<{ weeks: ExtraWeek[]; paid: number; paidCredit: number; paidKept: number; keptOvertime: number; uncounted: number }> {
  const period = await getPeriod(db, org.id, user.id, year, month);
  const closed = period && isFrozenStatus(period.status) ? await ensureSnapshot(db, org, user, period.id) : null;
  const terms = closed ? { rules: closed.rules, employment: closed.employment } : await getTerms(db, period);
  const { extraWeeks = [], settlement, bookings, ...summary } = await evaluateMonth(db, org, user, year, month, 0, terms, { average: false, extraWeeks: true });
  // credit paid without a surcharge had it already, so it is kept overtime and no extra hours
  return { weeks: extraWeeks, paid: settlement ? payable({ ...summary, settlement }, terms?.employment ?? userEmployment(user, orgRules(org))).mehrarbeit : 0, paidCredit: paidOut({ bookings }, 'payout50'), paidKept: paidOut({ bookings }, 'payout'), keptOvertime: settlement ? settlement.kept50 + settlement.kept100 + settlement.bonus : 0, uncounted: closed ? Math.max(0, partTime(summary) - partTime(closed.summary)) : 0 };
}

/** Fingerprint of the month's bookings and absences as they are now (see recordsFingerprint). */
export async function monthFingerprint(db: DbClient, orgId: string, userId: string, year: number, month: number): Promise<string> {
  const { from, to } = monthRange(year, month);
  const [entries, absences] = await Promise.all([listEntries(db, orgId, userId, from, to), listAbsences(db, orgId, userId, from, to)]);
  return recordsFingerprint(entries.map(toEntry), absences.map(toAbsence), from, to);
}

const termsOf = perPerson((db, ids: string[]) => db.query<{ id: string; terms: PeriodTerms | null }>(`select id, terms from zt_periods where id = any($1::uuid[])`, [ids]).then((r) => r.rows), (p) => p.id);
/** Contract and rules kept from an earlier approval; only reopened months that were not approved again have them. */
export async function getTerms(db: DbClient, period: PeriodRow | null): Promise<PeriodTerms | null> {
  if (!period || isFrozenStatus(period.status)) return null;
  return (await termsOf(db, period.id))[0]?.terms ?? null;
}

/** With `balances: false` a month nobody handed in yet starts at zero: that saves working out every month before it. */
export async function evaluateUserMonth(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number, opts: { balances?: boolean } = {}): Promise<EvaluatedPeriod> {
  const [period, projects] = await Promise.all([getPeriod(db, org.id, user.id, year, month), listProjects(db, org.id, false)]);
  if (period && isFrozenStatus(period.status)) {
    const snap = await ensureSnapshot(db, org, user, period.id);
    if (snap) return fromSnapshot(snap, period, org, user, projects);
  }
  // what changed since a submission is told by the balance, too
  return evaluateLive(db, org, user, year, month, period, projects, opts.balances === false && !period?.submitted_at);
}

/** The month calculated from today's bookings, whatever its status. */
export async function evaluateLive(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number, period: PeriodRow | null, projects: ProjectRow[], fromZero = false): Promise<EvaluatedPeriod> {
  const opening: Pick<OpeningBalance, 'minutes' | 'correction' | 'openMonths'> = fromZero ? { minutes: 0, correction: 0, openMonths: {} } : await openingBalance(db, org, user, year, month);
  const kept = await getTerms(db, period);
  const { employment, rules } = kept ?? termsToday(org, user, year, month);
  const summary = await evaluateMonth(db, org, user, year, month, opening.minutes, kept);
  if (opening.correction) summary.balanceCorrectionMinutes = opening.correction;
  const submission = await submissionOf(db, period);
  const changes = period && submission?.by === 'employee' ? changesSince(period.summary, summary, await monthFingerprint(db, org.id, user.id, year, month), employment.freelance) : null;
  return {
    summary,
    period,
    projects,
    org: { ...org, time_zone: rules.timeZone },
    user,
    employment,
    rules,
    submission,
    approverName: null,
    changedAfterSubmission: !!changes?.records,
    recalculatedAfterSubmission: !!changes?.figures,
    keptTerms: !!kept,
    differences: [],
    corrections: [],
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
    recalculatedAfterSubmission: !!snap.recalculatedAfterSubmission,
    keptTerms: false,
    differences: snap.differences ?? [],
    corrections: snap.corrections ?? [],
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

const nameOf = perPerson((db, ids: string[]) => db.query<{ id: string; name: string }>(`select id, name from zt_users where id = any($1::uuid[])`, [ids]).then((r) => r.rows), (u) => u.id);
async function personName(db: DbClient, id: string | null): Promise<string | null> {
  return id ? ((await nameOf(db, id))[0]?.name ?? null) : null;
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
    recalculatedAfterSubmission: e.recalculatedAfterSubmission,
    openMonths: e.openMonths,
    summary: { ...e.summary, days: e.summary.days.map((d) => ({ ...d, entries: d.entries.map((x) => ({ ...x, status: 'approved' as const })) })) },
  };
}

const snapshotOf = perPerson((db, ids: string[]) => db.query<{ id: string; snapshot: PeriodSnapshot | null }>(`select id, snapshot from zt_periods where id = any($1::uuid[])`, [ids]).then((r) => r.rows), (p) => p.id);
/**
 * Snapshot of a closed month. Months approved before snapshots existed get theirs here, once: stored figures and
 * balances stay as approved, only what was not stored then is taken from today's data, and figures that would come
 * out differently today are listed. Safe to call from several replicas at the same time.
 */
export async function ensureSnapshot(db: DbClient, org: OrgRow, user: UserRow, periodId: string): Promise<PeriodSnapshot | null> {
  const stored = (await snapshotOf(db, periodId))[0]?.snapshot;
  if (stored) return stored;
  return inTx(db, async (c) => {
    await lockUsers(c, [user.id]);
    const { rows: cur } = await c.query<PeriodRow & { snapshot: PeriodSnapshot | null }>(`select ${PERIOD_COLS}, snapshot from zt_periods where id = $1`, [periodId]);
    const p = cur[0];
    if (!p || !isFrozenStatus(p.status) || p.snapshot) return p?.snapshot ?? null;
    const live = await evaluateMonth(c, org, user, p.year, p.month, p.balance_start, null);
    const summary = restoreSummary(p.summary ?? {}, live, p.balance_start, p.balance_end);
    const { rules, employment } = termsToday(org, user, p.year, p.month);
    const { openMonths, expectedStart } = await assumedOpenMonths(c, org.id, user, employment, p);
    const differences = snapshotDifferences(summary, live);
    if (expectedStart !== p.balance_start) differences.push({ field: 'balanceStart', label: 'Saldo Vormonat', unit: 'min', stored: p.balance_start, recalculated: expectedStart });
    const snapshot: PeriodSnapshot = {
      ...buildSnapshot({ summary, period: p, projects: await listProjects(c, org.id, false), org, user, employment, rules, submission: await submissionOf(c, p), approverName: null, changedAfterSubmission: false, recalculatedAfterSubmission: false, keptTerms: false, differences: [], corrections: [], openMonths }, await personName(c, p.approved_by)),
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
  const account = accountStart(emp, user.created_at, await historyCut(db, user.id));
  const base = prev ? prev.balance_end : account.balance;
  const openMonths: Record<string, number> = Object.assign({}, ...before.map((r) => r.open_months ?? {}));
  let [cy, cm] = prev ? nextMonth(prev.year, prev.month) : account.start;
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

export { monthKey, nextMonth, prevMonth };
