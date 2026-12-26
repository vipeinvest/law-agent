import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { contractOn, contractsBetween } from '@/domain/contract';
import { holidayMap } from '@/domain/holidays';
import { ACCIDENT_WAIT, ILLNESS_WAIT, sickLeaves, SUBSIDY_STAFF, SUBSIDY_YEARS, subsidyDays, type SickLeave } from '@/domain/sick-leave';
import { addDays, addYears, isoWeekday, toISODate } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { inTx, lockUsers } from './locks';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { listOrgAbsences, listUsers } from './repo';

/**
 * Sick leaves for which a small company gets part of the pay back from the AUVA (ASVG § 53b), if it asks for it in time.
 * The records say when somebody was ill, not why, so shorter ones are listed apart: for them it takes an accident.
 */
export interface SubsidyCase extends SickLeave {
  userId: string;
  name: string;
  /** `short`: only after an accident; `running`: not over yet; `check`: other days than when it was marked. */
  state: 'open' | 'check' | 'running' | 'short' | 'claimed' | 'skipped';
  /** Days the subsidy is for at most when it is an illness. */
  subsidy: number;
  /** Last day to claim it. */
  deadline: string;
  /** Average number of employees in the year before. */
  staff: number;
  /** What was marked, for the days it was marked for. */
  marks: Mark[];
}
interface Mark {
  from: string;
  to: string;
  status: 'claimed' | 'skipped';
}

const HEADCOUNT_MONTHS = 12;

/** Neither is an employee: owners, and the payroll office, which mostly works for many companies. */
const isStaff = (u: Pick<UserRow, 'role'>) => u.role !== 'owner' && u.role !== 'payroll';

type Stay = { from: string; to: string };
/** From when to when people were employed, as far as Fairhours knows; without a first day, always. */
function stays(users: UserRow[], org: OrgRow): Stay[] {
  const rules = orgRules(org);
  return users.filter(isStaff).map((u) => ({ emp: userEmployment(u, rules), u })).filter(({ emp, u }) => u.active || emp.endDate).map(({ emp }) => ({ from: emp.startDate ?? '', to: emp.endDate ?? '9999-12-31' }));
}
/** Average number in the year before a day. */
function average(all: Stay[], before: string): number {
  const days = Array.from({ length: HEADCOUNT_MONTHS }, (_, i) => addDays(before, -30 * i - 1));
  return days.reduce((sum, d) => sum + all.filter((x) => x.from <= d && x.to >= d).length, 0) / days.length;
}
export const averageStaff = (users: UserRow[], org: OrgRow, before: string): number => average(stays(users, org), before);

export interface SubsidyList {
  cases: SubsidyCase[];
  /** Claimed, but no sick leave is entered for these days any more. */
  gone: Array<{ userId: string; name: string; from: string; to: string }>;
  /** Average number of employees in the last year. */
  staff: number;
}

/** Those somebody still has to look at: long enough, nothing noted for these days, and the company was small enough. */
export const toClaim = (cases: SubsidyCase[]): SubsidyCase[] => cases.filter((c) => (c.state === 'open' || c.state === 'check') && c.staff <= SUBSIDY_STAFF);

export async function subsidyList(db: DbClient, org: OrgRow, today: string, only?: string): Promise<SubsidyList> {
  const users = await listUsers(db, org.id, { includeInactive: true });
  const since = addYears(today, -SUBSIDY_YEARS);
  const rules = orgRules(org);
  // from a year earlier, so that a sick leave from then is not taken for one that began later
  const first = addYears(since, -1);
  const onPlan = users.filter((u) => (!only || u.id === only) && contractsBetween(userEmployment(u, rules), first, today).some((c) => c.contract.targetMode === 'plan')).map((u) => u.id);
  const [notes, { rows: marks }, { rows: shifts }] = await Promise.all([
    listOrgAbsences(db, org.id, first, '9999-12-31', 'approved').then((all) => all.filter((a) => a.type === 'sick' && (!only || a.user_id === only))),
    db.query<{ user_id: string; date_from: string; date_to: string; status: 'claimed' | 'skipped'; rest: boolean }>(`select user_id, date_from, date_to, status, rest from zt_sick_claims where org_id = $1 order by date_from`, [org.id]),
    onPlan.length ? db.query<{ user_id: string; date: string }>(`select distinct user_id, date from zt_shifts where org_id = $1 and user_id = any($2::uuid[]) and date >= $3 and status = 'published' and deleted_at is null`, [org.id, onPlan, first]) : { rows: [] },
  ]);
  const holidays = holidayMap(Array.from({ length: SUBSIDY_YEARS + 3 }, (_, i) => Number(today.slice(0, 4)) - SUBSIDY_YEARS - 1 + i), rules.extraHolidays);
  const planned = new Set(shifts.map((x) => `${x.user_id} ${x.date}`));
  const employed = stays(users, org);
  const cases = users.filter(isStaff).flatMap((u) => {
    const mine = notes.filter((n) => n.user_id === u.id).map((n) => ({ dateFrom: n.date_from, dateTo: n.date_to }));
    if (!mine.length) return [];
    const emp = userEmployment(u, rules);
    const isOff = (d: string) => {
      const c = contractOn(emp, d);
      return c.targetMode === 'plan' ? !planned.has(`${u.id} ${d}`) : (holidays.get(d)?.factor ?? 0) >= 1 || !c.workDays.includes(isoWeekday(d));
    };
    const leaves = sickLeaves(mine, isOff).filter((s) => s.from <= today).map((leave) => {
      const own = marks.filter((m) => m.user_id === u.id && m.date_from <= leave.to && m.date_to >= leave.from).map((m) => ({ from: m.date_from, to: m.date_to, status: m.status, rest: m.rest }));
      const deadline = addDays(addYears(leave.from, SUBSIDY_YEARS), -1);
      const staff = average(employed, leave.from);
      const exact = own.length === 1 && !own[0].rest && own[0].from === leave.from && own[0].to === leave.to;
      const claim = own.some((m) => m.status === 'claimed') ? ('claimed' as const) : exact || deadline < today || staff > SUBSIDY_STAFF ? null : ('open' as const);
      return { ...leave, marks: own.map(({ rest: _, ...m }): Mark => m), exact, deadline, staff, claim };
    });
    const days = subsidyDays(leaves, emp.startDate);
    return leaves.flatMap(({ claim: _, exact, ...leave }, i): SubsidyCase[] => {
      const [mark] = leave.marks;
      if ((leave.days <= ACCIDENT_WAIT && !mark) || leave.deadline < today) return [];
      const running = leave.to >= today;
      const state = mark ? (exact ? mark.status : 'check') : leave.days <= ILLNESS_WAIT ? 'short' : running ? 'running' : 'open';
      // whether it gets longer than ten days is not known yet
      if (state === 'short' && running) return [];
      return [{ ...leave, userId: u.id, name: u.name, state, subsidy: days[i] }];
    });
  });
  const names = new Map(users.map((u) => [u.id, u.name]));
  const gone = marks
    .filter((m) => m.status === 'claimed' && (!only || m.user_id === only) && m.date_from >= since && !notes.some((n) => n.user_id === m.user_id && n.date_from <= m.date_to && n.date_to >= m.date_from))
    .map((m) => ({ userId: m.user_id, name: names.get(m.user_id) ?? '', from: m.date_from, to: m.date_to }));
  return { cases: cases.sort((a, b) => a.deadline.localeCompare(b.deadline) || a.name.localeCompare(b.name, 'de')), gone, staff: average(employed, today) };
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const claimSchema = z.object({ userId: z.string().uuid(), from: day, to: day, status: z.enum(['claimed', 'skipped']).nullable() });

/** Notes that the subsidy for a sick leave was claimed, or that nobody will; null takes the note back. */
export async function markClaim(db: DbClient, org: OrgRow, actor: AuditActor, b: z.infer<typeof claimSchema>): Promise<void> {
  await inTx(db, async (c) => {
    await lockUsers(c, [b.userId]);
    const { cases, gone } = await subsidyList(c, org, toISODate(new Date(), org.time_zone), b.userId);
    const same = (x: { from: string; to: string }) => x.from === b.from && x.to === b.to;
    const found = cases.find(same) ?? (b.status ? undefined : gone.find(same));
    if (!found) throw new ApiError(409, 'Der Krankenstand wurde inzwischen geändert. Bitte die Seite neu laden.');
    await c.query(`delete from zt_sick_claims where org_id = $1 and user_id = $2 and date_from <= $4 and date_to >= $3`, [org.id, b.userId, b.from, b.to]);
    const add = `insert into zt_sick_claims (org_id, user_id, date_from, date_to, status, rest) values ($1,$2,$3,$4,$5,$6)`;
    if (b.status) await c.query(add, [org.id, b.userId, b.from, b.to, b.status, false]);
    // a mark that reached into another sick leave, because one was split, goes on there
    for (const m of (found as Partial<SubsidyCase>).marks ?? []) {
      for (const [from, to] of [[m.from, addDays(b.from, -1)], [addDays(b.to, 1), m.to]]) {
        if (from > to) continue;
        const { rows } = await c.query(`select 1 from zt_absences where org_id = $1 and user_id = $2 and type = 'sick' and status = 'approved' and deleted_at is null and date_from <= $4 and date_to >= $3 limit 1`, [org.id, b.userId, from, to]);
        if (rows.length) await c.query(add, [org.id, b.userId, from, to, m.status, true]);
      }
    }
    await audit(c, actor, org.id, 'sick_claim.set', 'user', b.userId, null, { user_id: b.userId, status: b.status });
  });
}
