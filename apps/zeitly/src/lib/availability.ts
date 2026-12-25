import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { availabilityFor, type Availability } from '@/domain/availability';
import { clockTime, isoDate } from '@/domain/fields';
import { addDays, toISODate } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { withUserLock } from './locks';
import { listPublishedShifts, type ShiftRow } from './repo-v2';
import { assertCanManage } from './team';

interface AvailabilityRow {
  id: string;
  user_id: string;
  kind: 'no' | 'yes';
  weekday: number | null;
  date_from: string | null;
  date_to: string | null;
  time_from: string | null;
  time_to: string | null;
}
/** More than anybody needs; keeps the planner quick. */
const MAX_PER_PERSON = 60;

export const availabilitySchema = z
  .object({
    userId: z.string().uuid().optional(),
    kind: z.enum(['no', 'yes']),
    weekday: z.number().int().min(1).max(7).nullable(),
    from: isoDate.nullable(),
    to: isoDate.nullable(),
    start: clockTime.nullable(),
    end: clockTime.nullable(),
  })
  .refine((b) => b.weekday !== null || (b.from && b.to), 'Bitte einen Wochentag oder Tage angeben.')
  .refine((b) => !b.from || !b.to || b.to >= b.from, 'Das Ende liegt vor dem Beginn.')
  .refine((b) => !b.start || !b.end || b.end > b.start, 'Die Uhrzeit „bis“ muss nach „ab“ liegen.')
  .refine((b) => !b.end || b.end > '00:00', 'Die Uhrzeit „bis“ muss nach „ab“ liegen.');
export type AvailabilityInput = z.infer<typeof availabilitySchema>;

/** The log is kept for years; when somebody could not work is nobody's business by then. */
const inLog = (r: AvailabilityRow) => ({ user_id: r.user_id, kind: r.kind });
const toAvailability = (r: AvailabilityRow): Availability => ({ id: r.id, kind: r.kind, weekday: r.weekday, from: r.date_from, to: r.date_to, start: r.time_from, end: r.time_to });

/** Entries of these people that matter between two days, by person. */
export async function listAvailability(db: DbClient, orgId: string, userIds: string[], from: string, to: string): Promise<Record<string, Availability[]>> {
  const { rows } = await db.query<AvailabilityRow>(
    `select id, user_id, kind, weekday, date_from, date_to, time_from, time_to from zt_availability
      where org_id = $1 and user_id = any($2::uuid[]) and (date_to is null or date_to >= $3::date) and (date_from is null or date_from <= $4::date)
      order by weekday nulls last, date_from, time_from nulls first, created_at`,
    [orgId, userIds, from, to],
  );
  const out: Record<string, Availability[]> = {};
  for (const r of rows) (out[r.user_id] ??= []).push(toAvailability(r));
  return out;
}

/** Shifts the person knows already although they cannot work then: entering it changes nothing about them. */
async function planned(db: DbClient, s: Session, userId: string, a: Availability): Promise<ShiftRow[]> {
  if (a.kind !== 'no') return [];
  const today = toISODate(new Date(), s.org.time_zone);
  const shifts = await listPublishedShifts(db, s.org.id, today, addDays(today, 60), userId);
  return shifts.filter((x) => availabilityFor([a], { date: x.date, start: x.start_time, end: x.end_time }).no.length > 0);
}

/** Entered by the person, or by the manager for somebody who does not use the app. */
export async function addAvailability(db: DbClient, s: Session, actor: AuditActor, b: AvailabilityInput): Promise<{ availability: Availability; planned: ShiftRow[] }> {
  const person = await assertCanManage(db, s, b.userId);
  const today = toISODate(new Date(), s.org.time_zone);
  if (b.to && b.to < today) throw new ApiError(400, 'Diese Tage sind schon vorbei.');
  if (b.weekday === null && b.to! > addDays(b.from!, 366)) throw new ApiError(400, 'Bitte höchstens ein Jahr auf einmal eintragen.');
  return withUserLock(db, person.id, async (c) => {
    const values = [s.org.id, person.id, b.kind, b.weekday, b.from, b.to, b.start, b.end];
    const { rows: own } = await c.query<AvailabilityRow & { same: boolean }>(
      `select *, (kind = $3 and weekday is not distinct from $4::smallint and date_from is not distinct from $5::date and date_to is not distinct from $6::date
                  and time_from is not distinct from $7::text and time_to is not distinct from $8::text) as same
         from zt_availability where org_id = $1 and user_id = $2 and (date_to is null or date_to >= $9::date)`,
      [...values, today],
    );
    const same = own.find((r) => r.same);
    if (!same && own.length >= MAX_PER_PERSON) throw new ApiError(409, `Mehr als ${MAX_PER_PERSON} Einträge gehen nicht. Bitte zuerst alte entfernen.`);
    const row = same ?? (await c.query<AvailabilityRow>(`insert into zt_availability (org_id, user_id, kind, weekday, date_from, date_to, time_from, time_to, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`, [...values, s.user.id])).rows[0];
    if (!same) await audit(c, actor, s.org.id, 'availability.create', 'availability', row.id, null, inLog(row));
    const availability = toAvailability(row);
    return { availability, planned: await planned(c, s, person.id, availability) };
  });
}

export async function removeAvailability(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<void> {
  const { rows } = await db.query<AvailabilityRow>(`select * from zt_availability where org_id = $1 and id = $2`, [s.org.id, id]);
  if (!rows[0]) throw new ApiError(404, 'Eintrag nicht gefunden.');
  await assertCanManage(db, s, rows[0].user_id);
  const gone = await db.query(`delete from zt_availability where org_id = $1 and id = $2 returning id`, [s.org.id, id]);
  if (gone.rows.length) await audit(db, actor, s.org.id, 'availability.delete', 'availability', id, inLog(rows[0]), null);
}

/** Whether the company plans shifts at all; without a roster nobody has to say when they can work. */
export async function usesRoster(db: DbClient, orgId: string): Promise<boolean> {
  return (await db.query(`select 1 from zt_shifts where org_id = $1 and deleted_at is null and date > current_date - 60 limit 1`, [orgId])).rows.length > 0;
}
