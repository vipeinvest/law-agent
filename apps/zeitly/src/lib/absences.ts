import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { addDays } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { assertRangeEditable, editRanges, withUserLock } from './locks';
import { dropFromNotice } from './notices';
import { insertAbsence, softDeleteAbsence, type AbsenceRow } from './repo';
import { withdrawAutoBookings } from './roster';
import { assertNoOverlap } from './vacation';

/** Parental leave and the like last longest. */
const MAX_DAYS = 3 * 366;

export const absenceSchema = z.object({
  dateFrom: isoDate,
  dateTo: isoDate,
  type: z.enum(['vacation', 'sick', 'time_comp', 'special_leave', 'care_leave', 'training', 'unpaid', 'other']),
  halfDay: z.boolean().default(false),
  /** Only so many hours of the one day. */
  minutes: z.number().int().min(1).max(1440).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});
export type AbsencePayload = z.infer<typeof absenceSchema>;
const inPart = (b: AbsencePayload) => b.halfDay || !!b.minutes;

export function checkAbsence(b: AbsencePayload): void {
  if (b.dateTo < b.dateFrom) throw new ApiError(400, 'Das Ende liegt vor dem Beginn.');
  if (b.dateTo > addDays(b.dateFrom, MAX_DAYS)) throw new ApiError(400, 'Eine Abwesenheit kann höchstens drei Jahre dauern. Bitte das Ende prüfen.');
  if (b.minutes && b.dateFrom !== b.dateTo) throw new ApiError(400, 'Stunden nur bei eintägigen Abwesenheiten.');
  if (b.minutes && (b.type === 'vacation' || b.type === 'sick')) throw new ApiError(400, 'Urlaub und Krankenstand gibt es nur in ganzen oder halben Tagen.');
  if (b.halfDay && b.dateFrom !== b.dateTo) throw new ApiError(400, 'Halbe Tage nur bei eintägigen Abwesenheiten.');
}

/** Whole days off over times that somebody recorded are asked about: often it is only the wrong date. */
export async function assertNoTimes(c: DbClient, orgId: string, userId: string, b: AbsencePayload): Promise<void> {
  // whoever falls ill during the day has worked on it
  if (inPart(b) || (b.type === 'sick' && b.dateFrom === b.dateTo)) return;
  // what the night run booked from the plan goes by itself, see withdrawAutoBookings
  const { rows } = await c.query<{ date: string }>(
    `select distinct to_char(date, 'YYYY-MM-DD') as date from zt_time_entries
     where org_id = $1 and user_id = $2 and date between $3 and $4 and deleted_at is null and type <> 'oncall' and not (source = 'plan' and created_by is null and updated_at = created_at) order by date`,
    [orgId, userId, b.dateFrom, b.dateTo],
  );
  if (rows.length) throw new ApiError(409, 'An diesen Tagen stehen schon Arbeitszeiten.', { times: rows.map((r) => r.date) });
}

export async function loadAbsence(db: DbClient, orgId: string, id: string): Promise<AbsenceRow> {
  const { rows } = await db.query<AbsenceRow>(`select * from zt_absences where org_id = $1 and id = $2 and deleted_at is null`, [orgId, id]);
  if (!rows[0]) throw new ApiError(404, 'Abwesenheit nicht gefunden.');
  return rows[0];
}

/** `first` runs under the lock of the person, before anything is checked; what it throws stops everything. */
export async function createAbsence(db: DbClient, s: Session, actor: AuditActor, userId: string, b: AbsencePayload, status: AbsenceRow['status'], first?: (c: DbClient) => Promise<void>): Promise<AbsenceRow> {
  checkAbsence(b);
  return editRanges(db, s, [{ userId, from: b.dateFrom, to: b.dateTo }], async (c) => {
    await first?.(c);
    await assertNoOverlap(c, s.org.id, { ...b, halfDay: inPart(b), userId }, hasRole(s.user, 'manager'));
    const created = await insertAbsence(c, s.org.id, userId, s.user.id, { dateFrom: b.dateFrom, dateTo: b.dateTo, type: b.type, halfDay: inPart(b), minutes: b.minutes, note: b.note?.trim() || null, status });
    await audit(c, actor, s.org.id, 'absence.create', 'absence', created.id, null, created);
    await withdrawAutoBookings(c, s, actor, created);
    return created;
  });
}

/** Takes an absence out, or withdraws a request. What is approved can only be taken out by managers. */
export async function removeAbsence(db: DbClient, s: Session, actor: AuditActor, userId: string, id: string): Promise<void> {
  await withUserLock(db, userId, async (c) => {
    const before = await loadAbsence(c, s.org.id, id);
    if (before.user_id === s.user.id && before.status !== 'requested' && !hasRole(s.user, 'manager')) throw new ApiError(409, 'Genehmigte Abwesenheiten können nur von Vorgesetzten entfernt werden.');
    // withdrawing a request changes no month, so a closed one does not matter
    if (before.status === 'approved') await assertRangeEditable(c, s, before.user_id, before.date_from, before.date_to);
    await softDeleteAbsence(c, s.org.id, id);
    // the notice about a company holiday no longer fits somebody who works then
    if (before.batch && !(await c.query(`select 1 from zt_absences where org_id = $1 and batch = $2 and user_id = $3 and deleted_at is null`, [s.org.id, before.batch, before.user_id])).rows.length) await dropFromNotice(c, s.org.id, before.batch, [before.user_id]);
    await audit(c, actor, s.org.id, 'absence.delete', 'absence', id, before, null);
  });
}
