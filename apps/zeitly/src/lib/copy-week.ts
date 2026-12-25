import 'server-only';
import type { DbClient } from '@/db/client';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { currentPlace } from '@/domain/places';
import { addDays } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { inTx, lockUsers } from './locks';
import { listOpenShifts } from './open-shifts';
import { orgRules } from './org';
import { orgPlaces } from './places';
import { listOrgAbsences } from './repo';
import { listShifts, type ShiftRow } from './repo-v2';
import { ofPeople, splitByLock } from './roster';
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
}

/**
 * Copy the shifts of the source week to the target week (drafts), open ones included, but not onto days off and,
 * unless asked for, holidays. Doing it again adds only what is missing.
 */
export async function copyWeek(db: DbClient, s: Session, actor: AuditActor, fromMonday: string, toMonday: string, opts: CopyOptions = {}): Promise<CopyResult> {
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const offset = Math.round((new Date(toMonday).getTime() - new Date(fromMonday).getTime()) / 86400000);
  const [fromSunday, sunday] = [addDays(fromMonday, 6), addDays(toMonday, 6)];
  return inTx(db, async (c) => {
    const team = await plannedPeople(c, s);
    const source = async () => ofPeople(await listShifts(c, s.org.id, fromMonday, fromSunday), team);
    const sourceOpen = async () => (opts.userIds ? [] : listOpenShifts(c, s, fromMonday, fromSunday));
    await lockUsers(c, (await source()).map((sh) => sh.user_id));
    await c.query(`select 1 from zt_shifts where org_id = $1 and id = any($2::uuid[]) order by id for update`, [s.org.id, (await sourceOpen()).map((x) => x.id)]);
    const moved = <T extends ShiftRow>(rows: T[]): T[] => rows.map((sh) => ({ ...sh, date: addDays(sh.date, offset) }));
    const src = moved((await source()).filter((sh) => !opts.userIds || opts.userIds.includes(sh.user_id)));
    const srcOpen = moved(await sourceOpen());
    const existing = await listShifts(c, s.org.id, toMonday, sunday);
    const existingOpen = await listOpenShifts(c, s, toMonday, sunday);
    const off = (await listOrgAbsences(c, s.org.id, toMonday, sunday, 'approved')).filter((a) => !a.half_day);
    const holidays = holidayMap(yearsInRange(toMonday, sunday), orgRules(s.org).extraHolidays);
    const works = (sh: ShiftRow) => opts.onHolidays || (holidays.get(sh.date)?.factor ?? 0) < 1;
    const has = (rows: ShiftRow[], sh: ShiftRow) => rows.some((e) => e.user_id === sh.user_id && e.date === sh.date && e.start_time === sh.start_time);

    const wanted = src.filter((sh) => !has(existing, sh));
    const isOff = (sh: ShiftRow) => off.some((a) => a.user_id === sh.user_id && a.date_from <= sh.date && a.date_to >= sh.date);
    const working = wanted.filter((sh) => !isOff(sh));
    const chosen = working.filter(works);

    // what still needs somebody: open shifts as they are, and those of people who have the day off. One that is in the
    // target week already counts, also when somebody has taken it since.
    const key = (sh: ShiftRow) => `${sh.date} ${sh.start_time} ${sh.end_time}`;
    const there = new Map<string, number>();
    for (const sh of [...existingOpen, ...existing.filter((e) => !has(src, e))]) there.set(key(sh), (there.get(key(sh)) ?? 0) + 1);
    const missing = <T extends ShiftRow>(rows: T[]): T[] =>
      rows.filter((sh) => {
        const n = there.get(key(sh)) ?? 0;
        if (n) there.set(key(sh), n - 1);
        return !n;
      });
    const open = missing(srcOpen);
    const absent = missing(wanted.filter(isOff)).map((sh) => ({ ...sh, department_id: team.find((u) => u.id === sh.user_id)?.department_id ?? null }));
    const needed = [...open, ...(opts.absentAsOpen ? absent : [])];
    const added = needed.filter(works);
    const left = { absent: opts.absentAsOpen ? 0 : absent.length, holiday: working.length - chosen.length + needed.length - added.length };

    const { open: free, locked } = await splitByLock(c, s, chosen);
    const place = (sh: ShiftRow) => currentPlace(orgPlaces(s.org), sh.location) ?? sh.location;
    for (const sh of [...free.map((x) => ({ ...x, department_id: null })), ...added.map((x) => ({ ...x, user_id: null }))]) {
      await c.query(`insert into zt_shifts (org_id, user_id, date, start_time, end_time, break_minutes, location, project_id, note, department_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [s.org.id, sh.user_id, sh.date, sh.start_time, sh.end_time, sh.break_minutes, place(sh as ShiftRow), sh.project_id, sh.note, sh.department_id, s.user.id]);
    }
    const result = { copied: free.length, open: added.length, locked, ...left };
    await audit(c, actor, s.org.id, 'shift.copy_week', 'shift', null, null, { fromMonday, toMonday, ...result });
    return result;
  });
}
