import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { addDays, toISODate } from '@/domain/time';
import { enterAbsence } from './absence-entry';
import type { Saved } from './absence-text';
import { removeAbsence } from './absences';
import { ApiError } from './api';
import type { AuditActor } from './audit';
import type { Session } from './auth';
import type { OrgRow, UserRow } from './org';
import { listAbsences, type AbsenceRow } from './repo';
import { timeOffAccount, type TimeOffAccount } from './time-off';
import { trialOf, trialOver } from './trial';
import { vacationYear } from './vacation';

/** What can be asked for at the shared tablet. Sick leave is not among it and never shown there: others stand nearby. */
const TYPES = ['vacation', 'time_comp'] as const;
/** How long a decision is pointed out and stays in the list after the days themselves. */
const DECIDED_DAYS = 14;
/** The list shows as far ahead as one can ask. */
const AHEAD_DAYS = 400;

export const leaveActSchema = z.union([
  z.object({ ask: z.object({ /** Stays the same when the request is sent again. */ clientId: z.string().uuid(), type: z.enum(TYPES), dateFrom: isoDate, dateTo: isoDate, halfDay: z.boolean().default(false) }) }),
  z.object({ withdraw: z.string().uuid() }),
]);
export type LeaveAct = z.infer<typeof leaveActSchema>;

export interface LeaveView {
  today: string;
  /** This year and the next. */
  years: Array<{ year: number; left: number }>;
  /** Null for people without a time account. */
  timeOff: TimeOffAccount | null;
  /** Coming ones, open requests and what was decided lately, the next one first. */
  items: Array<{ id: string; type: (typeof TYPES)[number]; from: string; to: string; halfDay: boolean; status: AbsenceRow['status']; reason: string | null }>;
  saved?: Saved;
}

const isLeave = (a: AbsenceRow) => (TYPES as readonly string[]).includes(a.type);
const lately = (a: AbsenceRow, today: string, tz: string) => a.status !== 'requested' && !!a.decided_at && toISODate(a.decided_at, tz) >= addDays(today, -DECIDED_DAYS);

/** Whether somebody has decided about a request of this person lately. */
export async function leaveDecided(db: DbClient, org: OrgRow, userId: string, today: string): Promise<boolean> {
  const rows = await listAbsences(db, org.id, userId, addDays(today, -400), addDays(today, AHEAD_DAYS));
  return rows.some((a) => isLeave(a) && a.created_by === userId && a.decided_by !== userId && lately(a, today, org.time_zone));
}

export async function leaveView(db: DbClient, org: OrgRow, user: UserRow): Promise<LeaveView> {
  const today = toISODate(new Date(), org.time_zone);
  const year = Number(today.slice(0, 4));
  const rows = (await listAbsences(db, org.id, user.id, addDays(today, -400), addDays(today, AHEAD_DAYS))).filter((a) => isLeave(a) && (a.date_to >= today || a.status === 'requested' || lately(a, today, org.time_zone)));
  const years = [await vacationYear(db, org, user, year, today), await vacationYear(db, org, user, year + 1, today)];
  return {
    today,
    years: years.map((y) => ({ year: y.year, left: y.left })),
    timeOff: await timeOffAccount(db, org, user, today),
    items: rows.sort((a, b) => (a.date_from < b.date_from ? -1 : 1)).map((a) => ({ id: a.id, type: a.type as (typeof TYPES)[number], from: a.date_from, to: a.date_to, halfDay: a.half_day, status: a.status, reason: a.status === 'rejected' ? (a.decision_note ?? null) : null })),
  };
}

class Repeated extends Error {}

/** Asks for days off or withdraws a request. Sending the same once more, because the answer got lost, changes nothing. */
export async function leaveAct(db: Db, s: Session, actor: AuditActor, act: LeaveAct): Promise<Saved | undefined> {
  if (trialOf(s.org)?.over) throw trialOver();
  const today = toISODate(new Date(), s.org.time_zone);
  if ('withdraw' in act) {
    const { rows } = await db.query<{ status: string }>(`select status from zt_absences where org_id = $1 and user_id = $2 and id = $3 and deleted_at is null`, [s.org.id, s.user.id, act.withdraw]);
    if (rows.length && rows[0].status !== 'requested') throw new ApiError(409, 'Der Antrag wurde schon entschieden.');
    if (rows.length)
      await removeAbsence(db, s, actor, s.user.id, act.withdraw).catch((e) => {
        if (!(e instanceof ApiError && e.status === 404)) throw e; // the same tap a moment earlier
      });
    return undefined;
  }
  const { clientId, ...b } = act.ask;
  if (b.dateFrom < today) throw new ApiError(400, 'Hier geht das nur für heute und später. Vergangene Tage trägt deine Führungskraft ein.');
  if (b.dateTo > addDays(today, AHEAD_DAYS)) throw new ApiError(400, 'Hier geht das höchstens ein Jahr im Voraus. Bitte das Datum prüfen.');
  try {
    // taken in the same transaction as the request: a refused one frees the id again, a parallel repeat waits for the first one
    return await enterAbsence(db, s, actor, s.user, b, async (c) => {
      const { rows } = await c.query(`insert into zt_client_actions (user_id, client_id, org_id) values ($1,$2,$3) on conflict do nothing returning client_id`, [s.user.id, clientId, s.org.id]);
      if (!rows.length) throw new Repeated();
    });
  } catch (e) {
    if (e instanceof Repeated) return undefined;
    // the usual messages name the kind of the other absence, which may be sick leave, and pages that are not here
    if (e instanceof ApiError && e.status === 409) throw new ApiError(409, (e.details as { months?: unknown } | undefined)?.months ? 'Dieser Monat ist schon abgeschlossen. Bitte sprich mit deiner Führungskraft.' : 'In diesem Zeitraum ist schon eine Abwesenheit eingetragen oder beantragt. Bitte wähle andere Tage.');
    throw e;
  }
}
