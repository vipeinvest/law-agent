import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import type { ISODate } from '@/domain/types';
import { addDays, toISODate, weekStart } from '@/domain/time';
import { ApiError } from './api';
import { usesRoster } from './availability';
import type { OrgRow, UserRow } from './org';
import { listDuties } from './oncall';
import { orgPlaces } from './places';
import { currentPlace } from '@/domain/places';
import { listOrgAbsences, listUsers, projectNames } from './repo';
import { listPublishedShifts } from './repo-v2';

/** Whose shifts employees see besides their own: nobody's, those of their department, or everybody's. */
export const TEAM_ROSTER = ['off', 'department', 'all'] as const;
export type TeamRoster = (typeof TEAM_ROSTER)[number];
export const teamRosterOf = (org: Pick<OrgRow, 'settings'>): TeamRoster => TEAM_ROSTER.find((x) => x === org.settings?.teamRoster) ?? 'off';

/** Whether there is a plan of the team to look at: shifts, or who is on call. */
export const showsTeamRoster = async (db: DbClient, org: OrgRow, user: UserRow): Promise<boolean> =>
  mayLook(org, user) && ((await usesRoster(db, org.id)) || (await db.query(`select 1 from zt_oncall where org_id = $1 and date > current_date - 60 limit 1`, [org.id])).rows.length > 0);
/** Not for payroll, and not for people who left and can still sign in for their documents. */
const mayLook = (org: OrgRow, user: UserRow): boolean => teamRosterOf(org) !== 'off' && user.role !== 'payroll' && !((user.employment?.endDate ?? '9999') < toISODate(new Date(), org.time_zone));

export interface TeamShift {
  id: string;
  name: string;
  own: boolean;
  start: string;
  end: string;
  location: string;
  project: string | null;
}

/**
 * The published plan of a week for colleagues: who works when and where. Who is off is simply not in it, without a word
 * about it, and so are hours, notes and drafts. Weeks that are over are not shown.
 */
export async function teamWeek(db: DbClient, org: OrgRow, viewer: UserRow, week: ISODate): Promise<{ monday: ISODate; days: Array<{ date: ISODate; shifts: TeamShift[]; oncall: Array<Omit<TeamShift, 'location' | 'project'>> }> }> {
  const scope = teamRosterOf(org);
  if (!mayLook(org, viewer)) throw new ApiError(404, 'Nicht gefunden');
  const first = weekStart(toISODate(new Date(), org.time_zone));
  const monday = week < first ? first : weekStart(week);
  const sunday = addDays(monday, 6);
  const team = (await listUsers(db, org.id)).filter((u) => u.active && (scope === 'all' || u.id === viewer.id || u.department_id === viewer.department_id));
  const people = new Map(team.map((u) => [u.id, u]));
  const off = (await listOrgAbsences(db, org.id, monday, sunday, 'approved')).filter((a) => !a.half_day);
  const shifts = (await listPublishedShifts(db, org.id, monday, sunday, team.map((u) => u.id))).filter((x) => people.has(x.user_id) && !((people.get(x.user_id)!.employment?.endDate ?? '9999') < x.date) && !off.some((a) => a.user_id === x.user_id && a.date_from <= x.date && a.date_to >= x.date));
  const there = (id: string, date: ISODate) => !((people.get(id)!.employment?.endDate ?? '9999') < date) && !off.some((a) => a.user_id === id && a.date_from <= date && a.date_to >= date);
  const duties = (await listDuties(db, org.id, [...people.keys()], monday, sunday)).filter((d) => there(d.userId, d.date));
  const places = orgPlaces(org);
  const projects = await projectNames(db, org.id, shifts.map((x) => x.project_id));
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((date) => ({
    date,
    shifts: shifts
      .filter((x) => x.date === date)
      .map((x) => ({ id: x.id, name: people.get(x.user_id)!.name, own: x.user_id === viewer.id, start: x.start_time, end: x.end_time, location: currentPlace(places, x.location) ?? x.location, project: projects.get(x.project_id ?? '') ?? null }))
      .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || byName(a, b)),
    oncall: duties.filter((d) => d.date === date).map((d) => ({ id: d.userId, name: people.get(d.userId)!.name, own: d.userId === viewer.id, start: d.start, end: d.end })),
  }));
  return { monday, days };
}
