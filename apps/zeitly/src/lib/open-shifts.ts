import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { assertDepartment, listDepartments, withDepartment, worksFor } from './departments';
import { inTx } from './locks';
import { placeFor } from './places';
import { endUnqualifiedOffers, lockQualifications, needsOf } from './qualifications';
import { shiftVersion, type ShiftRow } from './repo-v2';
import { daysOf, ofPeople, partsOf, sameVersion, shiftSchema } from './roster';
import type { UserRow } from './org';
import { assertProject, plannedPeople } from './team';

/** Shifts without a person: what is needed is planned first, who does it is found later (see replacement.ts). */

export const openShiftSchema = shiftSchema.omit({ userId: true }).extend({ departmentId: z.string().uuid().nullable().optional(), /** how many people are needed */ count: z.number().int().min(1).max(20).default(1) });

/** `user_id` is empty as long as nobody has the shift. */
export type OpenShiftRow = ShiftRow & { department_id: string | null; created_by: string | null };

const GONE = 'Schicht nicht gefunden oder schon vergeben.';
const ANY = `select id, org_id, coalesce(user_id::text, '') as user_id, date, start_time, end_time, break_minutes, location, project_id, note, status, adopted_entry_id, published, removed, needs, department_id, created_by
  from zt_shifts where org_id = $1 and deleted_at is null`;
const OPEN = `${ANY} and user_id is null`;

export async function getOpenShift(db: DbClient, orgId: string, id: string): Promise<OpenShiftRow | null> {
  return (await db.query<OpenShiftRow>(`${OPEN} and id = $2`, [orgId, id])).rows[0] ?? null;
}
/** Keeps everybody else from giving away or changing an open shift until the transaction ends. */
export const lockShift = (c: DbClient, orgId: string, id: string) => c.query(`select 1 from zt_shifts where org_id = $1 and id = $2 for update`, [orgId, id]);

/** Open shifts with the same key are needed several times over: it makes no difference who gets which. */
export const sameKind = (x: ShiftRow): string => {
  const v = shiftVersion(x);
  return JSON.stringify([...(Object.keys(v) as Array<keyof typeof v>).sort().map((k) => v[k] || null), x.department_id ?? null, [...x.needs].sort()]);
};
/** All open shifts of the same kind, this one included as long as it is open. `lock`: those nobody else is giving away right now. */
export async function openLike(db: DbClient, orgId: string, x: ShiftRow, lock = false): Promise<OpenShiftRow[]> {
  const { rows } = await db.query<OpenShiftRow>(`${OPEN} and not removed and date = $2 and start_time = $3 order by created_at, id${lock ? ' for update skip locked' : ''}`, [orgId, x.date, x.start_time]);
  return rows.filter((r) => sameKind(r) === sameKind(x));
}
/**
 * An open shift is given away, changed or gone: whoever was asked for it is now asked for the next one of the same kind,
 * and only when there is none the question ends. `x` is the shift as it was, `except` somebody who needs no question any more.
 */
export async function passOn(c: DbClient, orgId: string, x: ShiftRow, except: string | null = null): Promise<void> {
  const next = (await openLike(c, orgId, x, true)).find((r) => r.id !== x.id);
  if (next)
    await c.query(
      `update zt_shift_offers o set shift_id = $2 where shift_id = $1 and status in ('open','declined') and user_id is distinct from $3::uuid
       and not exists (select 1 from zt_shift_offers n where n.shift_id = $2 and n.user_id = o.user_id and n.status = 'open')`,
      [x.id, next.id, except],
    );
  await c.query(`update zt_shift_offers set status = 'withdrawn', answered_at = now() where shift_id = $1 and status = 'open'`, [x.id]);
}

/** Managers plan the open shifts of the departments their people work in, those for everybody and their own; admins all. */
async function plansFor(db: DbClient, s: Session): Promise<(x: OpenShiftRow) => boolean> {
  if (!hasRole(s.user, 'manager')) return () => false;
  if (hasRole(s.user, 'admin')) return () => true;
  const mine = new Set((await plannedPeople(db, s)).map((u) => u.department_id));
  const counts = worksFor(s.org, await listDepartments(db, s.org.id));
  return (x) => !x.department_id || mine.has(x.department_id) || mine.has(counts(x)) || x.created_by === s.user.id;
}

/** Shifts with and without a person at one and the same moment: nobody can be given an open one in between. */
export async function listAllShifts(db: DbClient, s: Session, from: string, to: string, people: UserRow[]): Promise<{ taken: ShiftRow[]; open: OpenShiftRow[] }> {
  const { rows } = await db.query<OpenShiftRow>(`${ANY} and date between $2 and $3 and not removed order by date, start_time, created_at, id`, [s.org.id, from, to]);
  const plans = await plansFor(db, s);
  return { taken: ofPeople(rows, people), open: rows.filter((x) => !x.user_id && plans(x)) };
}

export async function listOpenShifts(db: DbClient, s: Session, from: string, to: string): Promise<OpenShiftRow[]> {
  const { rows } = await db.query<OpenShiftRow>(`${OPEN} and date between $2 and $3 order by date, start_time, created_at, id`, [s.org.id, from, to]);
  return rows.length ? rows.filter(await plansFor(db, s)) : [];
}

/** The open shift, if this session may plan it. */
export async function openShiftOf(db: DbClient, s: Session, id: string): Promise<OpenShiftRow> {
  const x = await getOpenShift(db, s.org.id, id);
  if (!x || !(await plansFor(db, s))(x)) throw new ApiError(404, GONE);
  return x;
}

export async function saveOpenShift(db: DbClient, s: Session, actor: AuditActor, input: z.infer<typeof openShiftSchema>): Promise<{ count: number }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const parts = partsOf(input);
  for (const p of parts) await assertProject(db, s.org.id, p.projectId);
  await assertDepartment(db, s.org.id, input.departmentId);
  const values = (location: string) => [s.org.id, input.date, input.start, input.end, input.breakMinutes, location, input.projectId ?? null, input.note || null, input.departmentId ?? null];
  if (input.id) {
    await openShiftOf(db, s, input.id);
    return withDepartment(() => inTx(db, async (c) => {
      const known = await lockQualifications(c, s.org.id, input.needs ?? []);
      await lockShift(c, s.org.id, input.id!);
      const before = await openShiftOf(c, s, input.id!);
      await c.query(`update zt_shifts set date = $2, start_time = $3, end_time = $4, break_minutes = $5, location = $6, project_id = $7, note = $8, department_id = $9, needs = coalesce($11::uuid[], needs), updated_at = now() where org_id = $1 and id = $10`, [...values(placeFor(s.org, input.location, before.location)), before.id, needsOf(input.needs, known, before.needs)]);
      const after = (await getOpenShift(c, s.org.id, before.id))!;
      // whoever was asked was asked for another shift
      if (!sameVersion(shiftVersion(before), shiftVersion(after))) await passOn(c, s.org.id, before);
      else if (input.needs) await endUnqualifiedOffers(c, before.id);
      await audit(c, actor, s.org.id, 'shift.open_update', 'shift', before.id, before, after);
      return { count: 1 };
    }));
  }
  return withDepartment(() => inTx(db, async (c) => {
    const needs = needsOf(input.needs ?? [], await lockQualifications(c, s.org.id, input.needs ?? []));
    const { rows } = await c.query<{ id: string }>(`insert into zt_shifts (org_id, date, start_time, end_time, break_minutes, location, project_id, note, department_id, created_by, needs) select $1, d, p.start_time, p.end_time, p.break_minutes, p.location, p.project_id, $8, $9::uuid, $10::uuid, $12::uuid[] from unnest($2::date[]) d cross join unnest($3::text[], $4::text[], $5::int[], $6::text[], $7::uuid[]) p(start_time, end_time, break_minutes, location, project_id) cross join generate_series(1, $11::int) returning id`, [s.org.id, daysOf(input), parts.map((p) => p.start), parts.map((p) => p.end), parts.map((p) => p.breakMinutes), parts.map((p) => placeFor(s.org, p.location)), parts.map((p) => p.projectId), input.note || null, input.departmentId ?? null, s.user.id, input.count, needs]);
    for (const { id } of rows) await audit(c, actor, s.org.id, 'shift.open_create', 'shift', id, null, await getOpenShift(c, s.org.id, id));
    return { count: rows.length };
  }));
}

export async function deleteOpenShift(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<void> {
  await openShiftOf(db, s, id);
  await inTx(db, async (c) => {
    await lockShift(c, s.org.id, id);
    const before = await openShiftOf(c, s, id);
    await c.query(`update zt_shifts set deleted_at = now(), updated_at = now() where id = $1`, [id]);
    await passOn(c, s.org.id, before);
    await audit(c, actor, s.org.id, 'shift.open_delete', 'shift', id, before, null);
  });
}
