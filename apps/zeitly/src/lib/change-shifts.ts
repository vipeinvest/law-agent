import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { clockTime } from '@/domain/fields';
import { placeSchema } from '@/domain/places';
import { ApiError } from './api';
import type { AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { fmtDate } from './format';
import { inTx, lockUsers } from './locks';
import { deleteOpenShift, getOpenShift, saveOpenShift } from './open-shifts';
import { lockQualifications } from './qualifications';
import { deleteShift, getShift, upsertShift } from './roster';
import { assertCanManage } from './team';

const MAX = 500;

/** What is left out stays as it is with each of the shifts. */
export const changeSchema = z.object({
  /** Whose each of them was when it was chosen; null: nobody's yet. */
  shifts: z.array(z.object({ id: z.string().uuid(), userId: z.string().uuid().nullable() })).min(1).max(5000),
  remove: z.boolean().default(false),
  start: clockTime.optional(),
  end: clockTime.optional(),
  breakMinutes: z.number().int().min(0).max(600).optional(),
  location: placeSchema.optional(),
  projectId: z.string().uuid().nullable().optional(),
  note: z.string().max(300).nullable().optional(),
});

/** Changes or takes out several shifts, open ones included: all of them or none. */
export async function changeShifts(db: DbClient, s: Session, actor: AuditActor, input: z.infer<typeof changeSchema>): Promise<{ count: number; pending: number }> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const { shifts, remove, start, end, breakMinutes, location, projectId, note } = input;
  const change = { start, end, breakMinutes, location, projectId, note };
  if (!remove && Object.values(change).every((v) => v === undefined)) throw new ApiError(400, 'Bitte angeben, was sich ändern soll.');
  const chosen = new Map(shifts.map((x) => [x.id, x.userId]));
  if (chosen.size > MAX) throw new ApiError(400, `Höchstens ${MAX} Schichten auf einmal. Bitte in mehreren Schritten ändern.`);
  return inTx(db, async (c) => {
    const unique = Array.from(chosen.keys()).sort();
    const owners = Array.from(new Set(Array.from(chosen.values()).filter((id): id is string => !!id)));
    for (const id of owners) await assertCanManage(c, s, id);
    // people before qualifications and open shifts, as everywhere
    await lockUsers(c, owners);
    await lockQualifications(c, s.org.id);
    await c.query(`select id from zt_shifts where org_id = $1 and id = any($2::uuid[]) and user_id is null order by id for update`, [s.org.id, unique]);
    let pending = 0;
    for (const id of unique) {
      const taken = await getShift(c, s.org.id, id);
      if (taken && taken.user_id !== chosen.get(id)) throw new ApiError(409, 'Eine der Schichten hat inzwischen jemand anderer. Bitte neu laden.');
      const x = taken ?? (chosen.get(id) ? null : await getOpenShift(c, s.org.id, id));
      if (!x || x.removed) throw new ApiError(409, 'Eine der Schichten gibt es nicht mehr. Bitte neu laden.');
      try {
        if (remove) {
          if (!taken) await deleteOpenShift(c, s, actor, id);
          else if ((await deleteShift(c, s, actor, id)).pending) pending++;
          continue;
        }
        const next = { id, date: x.date, start: change.start ?? x.start_time, end: change.end ?? x.end_time, breakMinutes: change.breakMinutes ?? x.break_minutes, location: change.location ?? x.location, projectId: change.projectId === undefined ? x.project_id : change.projectId, note: change.note === undefined ? x.note : change.note };
        if (taken) {
          if ((await upsertShift(c, s, actor, { ...next, userId: taken.user_id })).published) pending++;
        } else await saveOpenShift(c, s, actor, { ...next, departmentId: (x as { department_id?: string | null }).department_id ?? null, count: 1 });
      } catch (e) {
        // with many shifts it has to be said which one it is about
        if (e instanceof ApiError && e.status === 400) throw new ApiError(400, `${fmtDate(x.date)}, ${x.start_time}–${x.end_time}: ${e.message}`);
        throw e;
      }
    }
    return { count: unique.length, pending };
  });
}
