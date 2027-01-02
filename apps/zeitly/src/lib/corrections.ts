import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { ApiError } from './api';
import { absenceSchema, checkAbsence, createAbsence, loadAbsence, removeAbsence, type AbsencePayload } from './absences';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { correctionText, getCorrection, listCorrections, rangesOf, type AbsenceChange, type AbsenceShape, type CorrectionRow, type EntryShape } from './correction-store';
import { breaksAfter, createEntry, entrySchema, patchEntry, removeEntry, toBreaks, toInstants } from './entries';
import { fmtMonth } from './format';
import { inTx, lockedMonths, lockUsers } from './locks';
import { wageValues } from './export/wages';
import type { UserRow } from './org';
import { ensureSnapshot, evaluateMonth, evaluateUserMonth } from './period';
import { approvePeriod, laterClosedMonths, reopenPeriod } from './periods';
import { getEntry, getUser, isFrozenStatus, isLockedStatus, listPeriodsBetween, type AbsenceRow, type EntryRow, type PeriodRow } from './repo';
import { monthKey, snapshotDifferences, termsOf, type SnapshotDifference } from './snapshot';
import { placeFor } from './places';
import { assertCanManage, assertProject, leadsOf } from './team';
import { breakKey, breakTimes } from '@/domain/breaks';
import { addDays, toLocalTime, weekStart } from '@/domain/time';

/** So many may wait for a decision per person. */
const MAX_OPEN = 40;

const entry = entrySchema.omit({ userId: true });
const common = { userId: z.string().uuid().optional(), reason: z.string().trim().min(1).max(500) };
const targetId = z.string().uuid();
export const correctionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('entry_create'), entry, ...common }),
  z.object({ action: z.literal('entry_update'), targetId, entry, ...common }),
  z.object({ action: z.literal('entry_delete'), targetId, ...common }),
  z.object({ action: z.literal('absence_create'), absence: absenceSchema, ...common }),
  z.object({ action: z.literal('absence_delete'), targetId, ...common }),
]);
export type CorrectionPayload = z.infer<typeof correctionSchema>;

const entryShape = (e: EntryRow, tz: string): EntryShape => ({ date: e.date, start: e.start_at && toLocalTime(e.start_at, tz), end: e.end_at && toLocalTime(e.end_at, tz), breakMinutes: e.break_minutes, breaks: breakTimes(e.breaks, tz), durationMinutes: e.start_at ? null : e.duration_minutes, type: e.type, location: e.location, projectId: e.project_id, note: e.note || null });
const entryChange = (e: z.infer<typeof entry>): EntryShape => ({ date: e.date, start: e.start || null, end: e.start ? e.end || null : null, breakMinutes: e.breakMinutes, breaks: e.breaks?.length ? e.breaks : null, durationMinutes: e.start ? null : (e.durationMinutes ?? null), type: e.type, location: e.location, projectId: e.projectId ?? null, note: e.note?.trim() || null });
const absenceShape = (a: AbsenceRow): AbsenceShape => ({ dateFrom: a.date_from, dateTo: a.date_to, type: a.type, halfDay: a.half_day, minutes: a.minutes ?? null, note: a.note || null });
const absenceChange = (a: AbsencePayload): AbsenceChange => ({ dateFrom: a.dateFrom, dateTo: a.dateTo, type: a.type, halfDay: a.halfDay || !!a.minutes, minutes: a.minutes ?? null, note: a.note?.trim() || null });
/** A field that an older request does not have counts as empty. */
const same = (a: object, b: object) => {
  const field = (x: object, k: string) => (k === 'breaks' ? breakKey((x as EntryShape).breaks) : ((x as Record<string, unknown>)[k] ?? null));
  return Object.keys({ ...a, ...b }).every((k) => field(a, k) === field(b, k));
};

/** Closed months the change touches, earliest first: a later one starts with the balance of the one before. */
async function closedMonths(db: DbClient, s: Session, userId: string, ranges: ReturnType<typeof rangesOf>): Promise<PeriodRow[]> {
  const found = new Map<string, PeriodRow>();
  for (const r of ranges) for (const p of await lockedMonths(db, s, userId, r.from, r.to)) found.set(p.id, p);
  return [...found.values()].sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month));
}

/**
 * Asks for a change in a month that is closed for this person. `openMonth`: also in an open one, for somebody who cannot
 * change it directly where they are. `first` runs in the same transaction before everything else.
 */
export async function requestCorrection(db: DbClient, s: Session, actor: AuditActor, b: CorrectionPayload, opts: { openMonth?: boolean; first?: (c: DbClient) => Promise<void> } = {}): Promise<CorrectionRow> {
  const tz = s.org.time_zone;
  const found = b.action === 'entry_update' || b.action === 'entry_delete' ? await getEntry(db, s.org.id, b.targetId) : b.action === 'absence_delete' ? await loadAbsence(db, s.org.id, b.targetId) : null;
  if (!found && (b.action === 'entry_update' || b.action === 'entry_delete')) throw new ApiError(404, 'Buchung nicht gefunden.');
  const user = await assertCanManage(db, s, found?.user_id ?? b.userId);
  return inTx(db, async (c) => {
    await lockUsers(c, [user.id]);
    await opts.first?.(c);
    let before: EntryShape | AbsenceShape | null = null;
    let change: EntryShape | AbsenceShape | null = null;
    let booked: EntryRow | null = null;
    if (b.action === 'entry_update' || b.action === 'entry_delete') {
      const row = await getEntry(c, s.org.id, b.targetId);
      if (!row) throw new ApiError(404, 'Buchung nicht gefunden.');
      booked = row;
      before = entryShape(row, tz);
    }
    if (b.action === 'absence_delete') {
      const row = await loadAbsence(c, s.org.id, b.targetId);
      if (row.status !== 'approved') throw new ApiError(409, 'Ein offener Antrag kann direkt zurückgezogen werden.');
      before = absenceShape(row);
    }
    if (b.action === 'entry_create' || b.action === 'entry_update') {
      const { startAt, endAt } = toInstants(b.entry, tz);
      if (!startAt && b.entry.durationMinutes == null) throw new ApiError(400, 'Bitte Beginn/Ende oder eine Dauer angeben.');
      if (startAt && !endAt) throw new ApiError(400, 'Bitte ein Ende angeben.');
      await assertProject(c, s.org.id, b.entry.projectId);
      b.entry.location = placeFor(s.org, b.entry.location, booked?.location);
      // the same breaks as when the request is taken over, so that it can be
      const { breakMinutes, breaks } = booked ? breaksAfter(booked, b.entry, startAt, endAt, tz) : toBreaks(b.entry, startAt, endAt, tz);
      change = { ...entryChange(b.entry), breakMinutes, breaks: breakTimes(breaks, tz) };
      if (before && same(before, change)) throw new ApiError(400, 'Bitte zuerst etwas ändern.');
    }
    if (b.action === 'absence_create') {
      checkAbsence(b.absence);
      change = absenceChange(b.absence);
    }
    const ranges = rangesOf({ before, change } as CorrectionRow);
    // somebody without the right to take an approved absence out can always ask for it
    const askOnly = opts.openMonth || (b.action === 'absence_delete' && !hasRole(s.user, 'manager'));
    if (!askOnly && !(await closedMonths(c, s, user.id, ranges)).length) throw new ApiError(409, 'Der Monat ist offen, du kannst das direkt ändern.');
    const { rows: open } = await c.query<{ target_id: string | null; change: unknown; action: string }>(`select target_id, change, action from zt_corrections where org_id = $1 and user_id = $2 and status = 'open'`, [s.org.id, user.id]);
    if (open.some((o) => ('targetId' in b ? o.target_id === b.targetId : o.action === b.action && same(change!, o.change as object)))) throw new ApiError(409, 'Dafür gibt es schon einen offenen Antrag.');
    if (open.length >= MAX_OPEN) throw new ApiError(429, 'Es warten schon sehr viele Anträge. Bitte zuerst entscheiden lassen.');
    const days = ranges.flatMap((r) => [r.from, r.to]).sort();
    const { rows } = await c.query<{ id: string }>(
      `insert into zt_corrections (org_id, user_id, requested_by, action, target_id, before, change, date_from, date_to, reason) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [s.org.id, user.id, s.user.id, b.action, 'targetId' in b ? b.targetId : null, before && JSON.stringify(before), change && JSON.stringify(change), days[0], days[days.length - 1], b.reason],
    );
    const row = (await getCorrection(c, s.org.id, rows[0].id))!;
    await audit(c, actor, s.org.id, 'correction.request', 'correction', row.id, null, { user_id: user.id, date: row.date_from, what: correctionText(row), reason: b.reason });
    return row;
  });
}

async function openCorrection(db: DbClient, s: Session, id: string): Promise<CorrectionRow> {
  const row = await getCorrection(db, s.org.id, id);
  if (!row) throw new ApiError(404, 'Antrag nicht gefunden.');
  await assertCanManage(db, s, row.user_id);
  if (row.status !== 'open') throw new ApiError(409, row.status === 'withdrawn' ? 'Der Antrag wurde zurückgezogen.' : 'Der Antrag wurde schon entschieden.');
  return row;
}

/** Runs fn with the request as it is once nobody else can decide it any more. */
async function withRequest<T>(db: DbClient, s: Session, id: string, fn: (c: DbClient, row: CorrectionRow) => Promise<T>): Promise<T> {
  const found = await openCorrection(db, s, id);
  return inTx(db, async (c) => {
    await lockUsers(c, [found.user_id]);
    return fn(c, await openCorrection(c, s, id));
  });
}

function assertMayDecide(s: Session, row: CorrectionRow): void {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  if ((row.user_id === s.user.id || row.requested_by === s.user.id) && !hasRole(s.user, 'admin')) throw new ApiError(403, 'Eigene Anträge können nicht selbst entschieden werden.');
}

const decide = (c: DbClient, s: Session, id: string, status: CorrectionRow['status'], note: string | null) => c.query(`update zt_corrections set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1`, [id, status, s.user.id, note]);

export async function withdrawCorrection(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<void> {
  await withRequest(db, s, id, async (c, row) => {
    if (row.user_id !== s.user.id && row.requested_by !== s.user.id) throw new ApiError(403, 'Zurückziehen kann nur, wer den Antrag gestellt hat.');
    await decide(c, s, id, 'withdrawn', null);
    await audit(c, actor, s.org.id, 'correction.withdraw', 'correction', id, null, { user_id: row.user_id, date: row.date_from });
  });
}

export async function rejectCorrection(db: DbClient, s: Session, actor: AuditActor, id: string, reason: string): Promise<CorrectionRow> {
  if (!reason.trim()) throw new ApiError(400, 'Bitte einen Grund angeben.');
  return withRequest(db, s, id, async (c, row) => {
    assertMayDecide(s, row);
    await decide(c, s, id, 'rejected', reason.trim());
    await audit(c, actor, s.org.id, 'correction.reject', 'correction', id, null, { user_id: row.user_id, date: row.date_from, reason: reason.trim() });
    return row;
  });
}

/** What taking a request over does to one month. */
export interface CorrectionEffect {
  year: number;
  month: number;
  /** Not changed itself: the week of the changed day ends here, and with it its overtime. */
  weekOnly: boolean;
  /** The contract of the approval is not on record, so today's is used. */
  newTerms: boolean;
  /** Payroll has the figures from before. */
  reported: boolean;
  differences: SnapshotDifference[];
  /** Findings that are new with the change. */
  findings: string[];
}
export interface CorrectionResult {
  row: CorrectionRow;
  months: CorrectionEffect[];
  laterClosed: string[];
}

/**
 * Makes the change. Closed months are opened for it and approved again in the same step, with contract and rules of
 * the earlier approval; the employee's confirmation stays on record together with the note that something changed after it.
 */
export async function applyCorrection(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<CorrectionResult> {
  return withRequest(db, s, id, async (c, row) => {
    assertMayDecide(s, row);
    const user = await assertCanManage(c, s, row.user_id);
    const ranges = rangesOf(row);
    const own = await closedMonths(c, s, user.id, ranges);
    assertMayOpen(s, own);
    await assertUnchanged(c, s, row);
    const nearby = await monthsSharingWeeks(c, s, user, ranges);
    const months = [...new Set([...ranges.flatMap((r) => [r.from.slice(0, 7), r.to.slice(0, 7)]), ...[...own, ...nearby.map((n) => n.period)].map((p) => monthKey(p.year, p.month))])].sort().map((m) => [Number(m.slice(0, 4)), Number(m.slice(5))] as const);
    const figures = async () => Promise.all(months.map(async ([y, m]) => (await evaluateUserMonth(c, s.org, user, y, m)).summary));
    const before = await figures();
    const week = () => Promise.all(nearby.map((n) => n.figures()));
    const weekBefore = await week();
    const afterClose = (await Promise.all(ranges.map((r) => listPeriodsBetween(c, s.org.id, user.id, r.from, r.to)))).flat().some((p) => isLockedStatus(p.status));
    const reason = `Antrag${row.requester_name ? ` von ${row.requester_name}` : ''}: ${row.reason}`.slice(0, 500);
    const opened: Array<{ p: PeriodRow; changed: boolean; recalculated: boolean; newTerms: boolean }> = [];
    // `weekOnly`: the records of the month stay, only its overtime moves
    const open = async (p: PeriodRow, weekOnly = false) => {
      const snap = (await ensureSnapshot(c, s.org, user, p.id))!;
      opened.push({ p, changed: !weekOnly || snap.changedAfterSubmission, recalculated: weekOnly || !!snap.recalculatedAfterSubmission, newTerms: !termsOf(snap) });
      await reopenPeriod(c, s, actor, user.id, p.year, p.month, reason);
      if (p.submitted_at) await c.query(`update zt_periods set submitted_at = $2, submitted_ip = $3, submitted_by = $4 where id = $1`, [p.id, p.submitted_at, p.submitted_ip, p.submitted_by]);
    };
    for (const p of own) await open(p);
    await change(c, s, actor, row);
    const weekAfter = await week();
    const moved = nearby.filter((_, i) => weekBefore[i] !== weekAfter[i]).map((n) => n.period);
    assertMayOpen(s, moved);
    for (const p of moved) await open(p, true);
    await decide(c, s, id, 'applied', null);
    await c.query(`update zt_corrections set after_close = $2 where id = $1`, [id, afterClose]);
    await audit(c, actor, s.org.id, 'correction.apply', 'correction', id, null, { user_id: user.id, date: row.date_from, what: correctionText(row) });
    opened.sort((a, b) => a.p.year * 12 + a.p.month - (b.p.year * 12 + b.p.month));
    for (const { p, changed, recalculated } of opened) await approvePeriod(c, s, actor, user.id, p.year, p.month, { correction: { changed, recalculated } });
    const after = await figures();
    // also a month that was corrected before and waits for the next export: payroll still has the first figures
    const { rows: reports } = await c.query<{ year: number; month: number }>(`select distinct year, month from zt_payroll_reports where org_id = $1 and user_id = $2`, [s.org.id, user.id]);
    const last = opened[opened.length - 1]?.p;
    const effects = months.flatMap(([year, month], i): CorrectionEffect[] => {
      const is = (p: { year: number; month: number }) => p.year === year && p.month === month;
      if (nearby.some((n) => is(n.period)) && !moved.some(is)) return [];
      const [was, now] = [before[i], after[i]];
      const known = new Set(was.violations.map((v) => `${v.date} ${v.code}`));
      const start: SnapshotDifference[] = was.balanceStartMinutes === now.balanceStartMinutes ? [] : [{ field: 'balanceStart', label: 'Saldo Vormonat', unit: 'min', stored: was.balanceStartMinutes, recalculated: now.balanceStartMinutes }];
      return [{
        year,
        month,
        weekOnly: moved.some(is),
        newTerms: opened.some((o) => is(o.p) && o.newTerms),
        reported: reports.some(is),
        differences: [...snapshotDifferences(was, now), ...start],
        findings: now.violations.filter((v) => v.severity !== 'info' && !known.has(`${v.date} ${v.code}`)).map((v) => v.message),
      }];
    });
    return { row, months: effects, laterClosed: last ? await laterClosedMonths(c, s.org.id, user.id, last.year, last.month) : [] };
  });
}

function assertMayOpen(s: Session, closed: PeriodRow[]): void {
  if (closed.length && !hasRole(s.user, 'admin')) throw new ApiError(403, `${closed.map((p) => fmtMonth(p.year, p.month)).join(', ')}: schon freigegeben. Übernehmen kann das nur ein Admin.`);
}

/**
 * Approved months that share a week with the changed days without being changed themselves. Overtime of a week counts
 * in the month in which the week ends, so a booking on the 31st can change what payroll gets for the next month.
 */
async function monthsSharingWeeks(c: DbClient, s: Session, user: UserRow, ranges: ReturnType<typeof rangesOf>): Promise<Array<{ period: PeriodRow; figures: () => Promise<string> }>> {
  const found = new Map<string, PeriodRow>();
  for (const r of ranges) for (const p of await listPeriodsBetween(c, s.org.id, user.id, weekStart(r.from), addDays(weekStart(r.to), 6))) if (isFrozenStatus(p.status)) found.set(p.id, p);
  const own = (p: PeriodRow) => ranges.some((r) => r.from.slice(0, 7) <= monthKey(p.year, p.month) && r.to.slice(0, 7) >= monthKey(p.year, p.month));
  return Promise.all(
    [...found.values()].filter((p) => !own(p)).map(async (period) => {
      const snap = (await ensureSnapshot(c, s.org, user, period.id))!;
      const terms = termsOf(snap);
      return { period, figures: async () => JSON.stringify(wageValues(await evaluateMonth(c, s.org, user, period.year, period.month, 0, terms, { average: false }), snap.employment)) };
    }),
  );
}

/** The booking or absence has to be as it was when the change was asked for. */
async function assertUnchanged(c: DbClient, s: Session, row: CorrectionRow): Promise<void> {
  if (!row.before || !row.target_id) return;
  const gone = new ApiError(409, 'Der Eintrag wurde inzwischen gelöscht. Bitte den Antrag ablehnen, wenn er erledigt ist.');
  const target = await (row.action === 'absence_delete' ? loadAbsence(c, s.org.id, row.target_id).then(absenceShape) : getEntry(c, s.org.id, row.target_id).then((e) => e && entryShape(e, s.org.time_zone))).catch(() => null);
  if (!target) throw gone;
  if (!same(target, row.before)) throw new ApiError(409, 'Der Eintrag wurde seit dem Antrag geändert. Bitte selbst prüfen und den Antrag ablehnen, wenn er erledigt ist.');
}

async function change(c: DbClient, s: Session, actor: AuditActor, row: CorrectionRow): Promise<void> {
  const tz = s.org.time_zone;
  switch (row.action) {
    case 'entry_create':
      await createEntry(c, s, actor, { ...row.change, userId: row.user_id }, tz, true);
      return;
    case 'entry_update':
      await patchEntry(c, s, actor, row.target_id!, row.change, tz, true);
      return;
    case 'entry_delete':
      return removeEntry(c, s, actor, row.target_id!);
    case 'absence_create':
      await createAbsence(c, s, actor, row.user_id, row.change, 'approved');
      return;
    case 'absence_delete':
      return removeAbsence(c, s, actor, row.user_id, row.target_id!);
  }
}

/** The same calculation as when taking the request over, taken back at the end. */
export async function previewCorrection(db: Db, s: Session, actor: AuditActor, id: string): Promise<CorrectionResult> {
  let result: CorrectionResult | null = null;
  const done = new Error('preview');
  await db.tx(async (c) => {
    result = await applyCorrection(c, s, actor, id);
    throw done;
  }).catch((e) => {
    if (e !== done) throw e;
  });
  return result!;
}

/** Whether this person can take the request over: approved months can only be opened by admins. */
export async function canApply(db: DbClient, s: Session, row: CorrectionRow): Promise<boolean> {
  if (hasRole(s.user, 'admin')) return true;
  if (row.user_id === s.user.id || row.requested_by === s.user.id) return false;
  return !(await closedMonths(db, s, row.user_id, rangesOf(row))).some((p) => isFrozenStatus(p.status));
}

/** How this person can get rid of each approved absence: directly, or by asking because the month is closed or the right is missing. */
export async function removalOf(db: DbClient, s: Session, userId: string, rows: AbsenceRow[]): Promise<Record<string, 'direct' | 'ask' | 'asked'>> {
  const approved = rows.filter((r) => r.status === 'approved');
  if (!approved.length) return {};
  const [first, last] = [approved.map((r) => r.date_from).sort()[0], approved.map((r) => r.date_to).sort().at(-1)!];
  const [locked, open] = [await lockedMonths(db, s, userId, first, last), await listCorrections(db, s.org.id, [userId], { status: 'open' })];
  const closed = (r: AbsenceRow) => locked.some((p) => monthKey(p.year, p.month) >= r.date_from.slice(0, 7) && monthKey(p.year, p.month) <= r.date_to.slice(0, 7));
  return Object.fromEntries(approved.map((r) => [r.id, open.some((c) => c.target_id === r.id) ? 'asked' : hasRole(s.user, 'manager') && !closed(r) ? 'direct' : 'ask']));
}

/** Who gets the mail about a new request: whoever can take it over, without the person asking. */
export async function decidersOf(db: DbClient, s: Session, row: CorrectionRow): Promise<string[]> {
  const frozen = (await Promise.all(rangesOf(row).map((r) => listPeriodsBetween(db, s.org.id, row.user_id, r.from, r.to)))).flat().some((p) => isFrozenStatus(p.status));
  if (!frozen) {
    const person = await getUser(db, s.org.id, row.user_id);
    return person ? (await leadsOf(db, person, s.user.id)).map((m) => m.email) : [];
  }
  const { rows } = await db.query<{ email: string }>(`select email from zt_users where org_id = $1 and active and deleted_at is null and email is not null and id <> $2 and role in ('admin','owner') order by name limit 5`, [s.org.id, s.user.id]);
  return rows.map((r) => r.email);
}
