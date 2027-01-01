import 'server-only';
import type { DbClient } from '@/db/client';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { currentPlace } from '@/domain/places';
import { addDays } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { withDepartment } from './departments';
import { lockQualifications } from './qualifications';
import { inTx, lockUsers } from './locks';
import { listAllShifts } from './open-shifts';
import { orgRules } from './org';
import { orgPlaces } from './places';
import { listOrgAbsences } from './repo';
import type { ShiftRow } from './repo-v2';
import { splitByLock } from './roster';
import { plannedPeople } from './team';

export interface CopyResult {
  copied: number;
  /** Shifts without a person that were added. */
  open: number;
  locked: number;
  /** Left out: the person has the whole day off. */
  absent: number;
  /** Left out: public holiday. */
  holiday: number;
}

export interface CopyOptions {
  userIds?: string[];
  onHolidays?: boolean;
  /** Shifts of people who have the day off become open shifts instead of being left out. */
  absentAsOpen?: boolean;
  /** One of several weeks: when all of its months are closed it is counted, not refused. */
  oneOfMany?: boolean;
  /** Shifts in turn: whose shifts a person gets instead of their own. Nobody gets a second one on a day that has one already. */
  as?: Record<string, string>;
  /** With `as`: a person only gets the shifts of these days of the source week, like somebody who works part-time. */
  only?: Record<string, string[]>;
}

/**
 * Copy the shifts of the source week to the target week (drafts), open ones included, but not onto days off and,
 * unless asked for, holidays. Doing it again adds only what is missing.
 */
export async function copyWeek(db: DbClient, s: Session, actor: AuditActor, fromMonday: string, toMonday: string, opts: CopyOptions = {}): Promise<CopyResult> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const offset = Math.round((new Date(toMonday).getTime() - new Date(fromMonday).getTime()) / 86400000);
  const [fromSunday, sunday] = [addDays(fromMonday, 6), addDays(toMonday, 6)];
  return withDepartment(() => inTx(db, async (c) => {
    const team = await plannedPeople(c, s);
    // everybody at once and before the open shifts: people and shifts are locked in this order everywhere
    await lockUsers(c, team.map((u) => u.id));
    const known = await lockQualifications(c, s.org.id);
    if (!opts.userIds) await c.query(`select 1 from zt_shifts where org_id = $1 and user_id is null and deleted_at is null and date between $2 and $3 order by id for update`, [s.org.id, fromMonday, fromSunday]);
    const before = await listAllShifts(c, s, fromMonday, fromSunday, team);
    const { taken: existing, open: existingOpen } = await listAllShifts(c, s, toMonday, sunday, team);
    const moved = <T extends ShiftRow>(rows: T[]): T[] => rows.map((sh) => ({ ...sh, date: addDays(sh.date, offset) }));
    const { as } = opts;
    const taken = as ? team.flatMap((u) => before.taken.filter((sh) => sh.user_id === (as[u.id] ?? u.id) && (opts.only?.[u.id]?.includes(sh.date) ?? true)).map((sh) => ({ ...sh, user_id: u.id }))) : before.taken;
    const src = moved(taken.filter((sh) => !opts.userIds || opts.userIds.includes(sh.user_id)));
    const srcOpen = opts.userIds ? [] : moved(before.open);
    const off = (await listOrgAbsences(c, s.org.id, toMonday, sunday, 'approved')).filter((a) => !a.half_day);
    const holidays = holidayMap(yearsInRange(toMonday, sunday), orgRules(s.org).extraHolidays);
    const works = (sh: ShiftRow) => opts.onHolidays || (holidays.get(sh.date)?.factor ?? 0) < 1;
    const has = (rows: ShiftRow[], sh: ShiftRow) => rows.some((e) => e.user_id === sh.user_id && e.date === sh.date && e.start_time === sh.start_time);

    const wanted = src.filter((sh) => !has(existing, sh) && !(as && existing.some((e) => e.user_id === sh.user_id && e.date === sh.date)));
    const isOff = (sh: ShiftRow) => off.some((a) => a.user_id === sh.user_id && a.date_from <= sh.date && a.date_to >= sh.date);
    const working = wanted.filter((sh) => !isOff(sh));
    const chosen = working.filter(works);

    // What still needs somebody: open shifts as they are, and those of people who have the day off. One of the same
    // department, place, hours and qualifications that is in the target week counts, also when somebody has taken it since. Whatever is
    // not clearly the same is added: one too many is seen, one that is missing is not.
    const place = (sh: ShiftRow) => currentPlace(orgPlaces(s.org), sh.location) ?? sh.location;
    const departmentOf = (userId: string) => team.find((u) => u.id === userId)?.department_id ?? null;
    const needOf = (sh: ShiftRow, department: string | null) => `${sh.date} ${sh.start_time} ${sh.end_time} ${place(sh)} ${department} ${[...sh.needs].sort().join()}`;
    const there = new Map<string, number>();
    const count = (key: string, n: number) => there.set(key, (there.get(key) ?? 0) + n);
    for (const sh of existingOpen) count(needOf(sh, sh.department_id), 1);
    const takers = existing.filter((e) => !has(src, e)).map((sh) => ({ sh, department: sh.department_id ?? departmentOf(sh.user_id) }));
    const missing = <T extends ShiftRow & { department_id: string | null }>(rows: T[]): T[] =>
      rows.filter((sh) => {
        const key = needOf(sh, sh.department_id);
        if (there.get(key)) return count(key, -1) && false;
        const i = takers.findIndex((t) => needOf(t.sh, sh.department_id && t.department) === key);
        if (i >= 0) takers.splice(i, 1);
        return i < 0;
      });
    const open = missing(srcOpen);
    const absent = missing(wanted.filter(isOff).map((sh) => ({ ...sh, department_id: sh.department_id ?? departmentOf(sh.user_id) })));
    const needed = [...open, ...(opts.absentAsOpen ? absent : [])];
    const added = needed.filter(works);
    const left = { absent: opts.absentAsOpen ? 0 : absent.length, holiday: working.length - chosen.length + needed.length - added.length };

    const { open: free, locked } = await splitByLock(c, s, chosen, undefined, added.length > 0 || opts.oneOfMany);
    for (const sh of [...free, ...added.map((x) => ({ ...x, user_id: null }))]) {
      await c.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, note, department_id, created_by, needs) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [s.org.id, sh.user_id, sh.date, sh.start_time, sh.end_time, sh.break_minutes, place(sh as ShiftRow), sh.project_id, sh.note, sh.department_id, s.user.id, sh.needs.filter((id) => known.has(id))]);
    }
    const result = { copied: free.length, open: added.length, locked, ...left };
    await audit(c, actor, s.org.id, 'shift.copy_week', 'shift', null, null, { fromMonday, toMonday, ...result });
    return result;
  }));
}
