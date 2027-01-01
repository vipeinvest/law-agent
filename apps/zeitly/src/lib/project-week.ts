import 'server-only';
import type { DbClient } from '@/db/client';
import { employedWithin } from '@/domain/stays';
import type { StaffingGap } from '@/domain/staffing';
import { addDays, toISODate } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { hasRole, type Session } from './auth';
import { listOpenShifts } from './open-shifts';
import { projectsFor } from './project-report';
import { guestsOf, type Guest } from './guests';
import { orgRules, userEmployment } from './org';
import { isEmployed, isOver } from './replacement';
import { listOrgAbsences, visibleUsers } from './repo';
import { listShifts, type ShiftRow } from './repo-v2';
import { shiftNetMinutes } from './roster';
import { staffingWeek } from './staffing';
import { offOn } from './work-ahead';

export interface ProjectShift {
  id: string;
  date: ISODate;
  start: string;
  end: string;
  /** null: nobody has it yet */
  name: string | null;
  /** `away`: the person is off that day or has left, so nobody comes. Why is not said here. */
  state: 'set' | 'draft' | 'away' | 'open';
  /** Somebody else can be looked for: nobody comes, it is not over, and the own team plans it. */
  replace: boolean;
}
export interface ProjectWeekRow {
  id: string;
  code: string;
  name: string;
  customer: string | null;
  days: Record<ISODate, ProjectShift[]>;
  /** of the shifts that take place */
  minutes: number;
  /** About how much a week the hours planned for the month are; null when there are none, or not all teams are seen. */
  perWeek: number | null;
  /** Shifts to come that nobody comes to. */
  gaps: number;
  /** From today on: where fewer are planned than it needs (see staffing.ts). */
  short: Record<ISODate, Array<StaffingGap & { qualification?: string | null }>>;
  /** Hours were planned for it, and there is no shift at all. */
  empty: boolean;
}

/** Months are not equally long: a year has twelve of them and 52.18 weeks. */
const weekOf = (month: number) => Math.round((month * 12) / (365.25 / 7) / 15) * 15;

/** The roster of a week by project: who is where, and where nobody is. */
export async function projectWeek(db: DbClient, s: Session, monday: ISODate): Promise<{ days: ISODate[]; rows: ProjectWeekRow[]; gaps: number; /** Hours in which somebody is missing that nobody has written out yet. */ short: number; /** All shifts without a person, also those that are over or that another team plans. */ unfilled: number }> {
  const sunday = addDays(monday, 6);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const all = hasRole(s.user, 'admin');
  const today = toISODate(new Date(), s.org.time_zone);
  const [{ projects }, people, shifts, open, absences, guests, staffing] = await Promise.all([
    projectsFor(db, s),
    visibleUsers(db, s.user, { includeInactive: true }),
    listShifts(db, s.org.id, monday, sunday),
    listOpenShifts(db, s, monday, sunday),
    listOrgAbsences(db, s.org.id, monday, sunday, 'approved'),
    guestsOf(db, s, monday, sunday),
    staffingWeek(db, s, monday),
  ]);
  const byId = new Map(people.map((u) => [u.id, u]));
  const shown = (x: ShiftRow): ProjectShift[] => {
    const u = byId.get(x.user_id);
    if (!u || x.removed) return [];
    const over = isOver(x, s.org);
    // who has left since was there all the same
    const employed = over ? employedWithin(userEmployment(u, orgRules(s.org)), x.date, x.date) : isEmployed(s.org, u, x.date);
    const gone = !x.adopted_entry_id && (!!offOn(absences, u.id, x.date) || !employed);
    return [{ id: x.id, date: x.date, start: x.start_time, end: x.end_time, name: u.name, state: gone ? 'away' : x.status === 'draft' ? 'draft' : 'set', replace: gone && !over }];
  };
  // given to somebody of the own team since: it stands there already, as it is planned now
  const planned = new Set(shifts.flatMap((x) => (byId.has(x.user_id) ? [x.id] : [])));
  const visiting = (g: Guest): ProjectShift => ({ id: g.id, date: g.date, start: g.start, end: g.end, name: g.name, state: g.away ? 'away' : 'set', replace: false });
  const rows = projects.flatMap((p): ProjectWeekRow[] => {
    const own = [
      ...shifts.filter((x) => x.project_id === p.id).flatMap((x) => shown(x).map((at) => ({ minutes: shiftNetMinutes(x), at }))),
      ...guests.filter((g) => g.projectId === p.id && !planned.has(g.id)).map((g) => ({ minutes: shiftNetMinutes({ start_time: g.start, end_time: g.end, break_minutes: g.breakMinutes }), at: visiting(g) })),
    ];
    const here = [...own.map((x) => x.at), ...open.filter((x) => x.project_id === p.id).map((x): ProjectShift => ({ id: x.id, date: x.date, start: x.start_time, end: x.end_time, name: null, state: 'open', replace: !isOver(x, s.org) }))];
    const calculated = all && p.active ? p.plannedMinutes : null;
    const rules = staffing.rules.filter((r) => r.projectId === p.id);
    const missing = staffing.gaps.filter((g) => g.date >= today).flatMap((g) => rules.filter((r) => r.id === g.ruleId).map((r) => ({ ...g, qualification: r.qualification })));
    if (!here.length && !calculated && !missing.length) return [];
    here.sort((a, b) => a.start.localeCompare(b.start) || (a.name ?? '').localeCompare(b.name ?? '', 'de'));
    return [
      {
        id: p.id,
        code: p.code,
        name: p.name,
        customer: p.customer,
        days: Object.fromEntries(days.map((d) => [d, here.filter((x) => x.date === d)])),
        minutes: own.reduce((n, x) => n + (x.at.state === 'away' ? 0 : x.minutes), 0),
        perWeek: calculated ? weekOf(calculated) : null,
        gaps: here.filter((x) => x.replace).length,
        short: Object.fromEntries(days.map((d) => [d, missing.filter((g) => g.date === d)])),
        empty: !here.length && !missing.length,
      },
    ];
  });
  const unfilled = rows.flatMap((r) => Object.values(r.days).flat()).filter((x) => x.state === 'away' || x.state === 'open').length;
  return { days, rows, gaps: rows.reduce((n, r) => n + r.gaps, 0), short: rows.reduce((n, r) => n + Object.values(r.short).flat().length, 0), unfilled };
}
