import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { checkAllIn, partOf, termsIn, type AllInCheck, type PayTerms } from '@/domain/all-in';
import { byName } from '@/domain/by-name';
import { agreedOn, contractOn, contractsBetween } from '@/domain/contract';
import { paidOut } from '@/domain/settlement';
import { contractAt, contractIn, employedWithin, spells } from '@/domain/stays';
import { addDays, diffDays, eachDay, isoWeekday, monthRange, toISODate } from '@/domain/time';
import { dailyTargetMinutes } from '@/domain/workday';
import type { DayResult, Employment, ISODate, PeriodSummary } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { together } from './batch';
import { inSalary } from './export/wages';
import { orgRules, userEmployment, type OrgRow } from './org';
import { evaluateUserMonth } from './period';
import { isFrozenStatus, recordsTime, visibleUsers, visibleUsersBetween } from './repo';

const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
const euros = z.number().min(1).max(100_000);
export const payTermsSchema = z.object({ userId: z.string().uuid(), from: month, pay: euros, base: euros, divider: z.number().min(50).max(250) });
export const dropPayTermsSchema = z.object({ userId: z.string().uuid(), from: month });

export async function listPayTerms(db: DbClient, orgId: string, userIds?: string[]): Promise<Array<PayTerms & { userId: string }>> {
  const { rows } = await db.query<{ user_id: string; from: string; pay: string; base: string; divider: string }>(
    `select user_id, to_char(valid_from, 'YYYY-MM') as from, pay, base, divider from zt_pay_terms where org_id = $1 and ($2::uuid[] is null or user_id = any($2::uuid[])) order by valid_from`,
    [orgId, userIds ?? null],
  );
  return rows.map((r) => ({ userId: r.user_id, from: r.from, pay: Number(r.pay), base: Number(r.base), divider: Number(r.divider) }));
}

async function person(db: DbClient, orgId: string, id: string): Promise<string> {
  const { rows } = await db.query<{ name: string }>(`select name from zt_users where org_id = $1 and id = $2 and deleted_at is null`, [orgId, id]);
  if (!rows[0]) throw new ApiError(404, 'Person nicht gefunden.');
  return rows[0].name;
}

/** The log says that it was entered and for when, the amounts stay out of it. */
export async function savePayTerms(db: Db, org: OrgRow, actor: AuditActor, b: z.infer<typeof payTermsSchema>): Promise<void> {
  if (b.base > b.pay) throw new ApiError(400, 'Das Grundgehalt ist höher als das ganze Gehalt. Bitte die beiden Beträge prüfen.');
  await person(db, org.id, b.userId);
  await db.query(
    `insert into zt_pay_terms (org_id, user_id, valid_from, pay, base, divider) values ($1,$2,$3::date,$4,$5,$6)
     on conflict (user_id, valid_from) do update set pay = excluded.pay, base = excluded.base, divider = excluded.divider, created_at = now()`,
    [org.id, b.userId, `${b.from}-01`, b.pay, b.base, b.divider],
  );
  await audit(db, actor, org.id, 'pay_terms.set', 'user', b.userId, null, { from: b.from });
}
export async function dropPayTerms(db: Db, org: OrgRow, actor: AuditActor, b: z.infer<typeof dropPayTermsSchema>): Promise<void> {
  await person(db, org.id, b.userId);
  const { rows } = await db.query(`delete from zt_pay_terms where org_id = $1 and user_id = $2 and valid_from = $3::date returning id`, [org.id, b.userId, `${b.from}-01`]);
  if (rows.length) await audit(db, actor, org.id, 'pay_terms.delete', 'user', b.userId, { from: b.from }, null);
}

export interface AllInPerson extends AllInCheck {
  userId: string;
  name: string;
  terms: PayTerms[];
  /** Month that a first salary counts from. */
  since: string;
  /** Nothing is on record in the time with an all-in contract. */
  nothing: boolean;
  /** Months that are over and have no records. Their overtime is not known, so their salary is no room for it either. */
  empty: string[];
  /** First month whose contract has other hours than the salary on record was entered for. */
  changed: string | null;
  /** Has a contract with flexitime, where credit left at the end of the period may be overtime as well. */
  flex: boolean;
  /** Time off and credit paid out, in minutes, that may have settled some of the overtime already. */
  settled: number;
  /** Last day that is known of somebody who is locked without a last day or records no times any more. */
  until: ISODate | null;
  parts: ContractPart[];
}
/** Hours of a contract as part of the normal week, and the month from which on a salary is taken to be for it. */
export interface ContractPart {
  from: string;
  part: number;
}
export interface AllInYear {
  people: AllInPerson[];
  /** All-in, but no times are recorded for them. */
  untimed: string[];
  /** A salary is on record that no contract and no month that is kept needs. */
  former: Array<{ userId: string; name: string; terms: PayTerms[]; parts: ContractPart[] }>;
}

interface Away {
  user_id: string;
  date_from: ISODate;
  date_to: ISODate;
  half_day: boolean;
  minutes: number | null;
}
/** Part of a day that is paid. A weekend between two unpaid days is unpaid as well, however the leave was entered. */
function paidPart(date: ISODate, contract: Employment, away: Away[]): number {
  const { workDays } = contract;
  // by a roster somebody works on other days than those of the contract, which are as long as an average one
  const dayOf = (d: ISODate) => dailyTargetMinutes(contract, isoWeekday(d)) || contract.weeklyMinutes / Math.max(1, workDays.length);
  const part = (a: Away, d: ISODate) => (a.minutes ? Math.min(1, a.minutes / Math.max(1, dayOf(d))) : a.half_day ? 0.5 : 1);
  const at = (d: ISODate) => Math.max(0, away.reduce((n, a) => n - (a.date_from <= d && d <= a.date_to ? part(a, d) : 0), 1));
  if (!away.length || at(date) < 1 || !workDays.length || workDays.includes(isoWeekday(date))) return at(date);
  const next = (step: number) => {
    let d = addDays(date, step);
    while (!workDays.includes(isoWeekday(d))) d = addDays(d, step);
    return at(d);
  };
  return Math.max(next(-1), next(1));
}
/** Last day of the month under an all-in contract: a salary entered for this month is for its hours. */
function salaryDay(emp: Employment, month: string): ISODate {
  const { from, to } = monthRange(Number(month.slice(0, 4)), Number(month.slice(5)));
  return [...eachDay(from, to)].findLast((d) => contractOn(emp, d).allIn && !(emp.startDate && d < emp.startDate) && !(emp.endDate && d > emp.endDate)) ?? to;
}
const partIn = (emp: Employment, month: string, week: number) => partOf(agreedOn(emp, salaryDay(emp, month)).weeklyMinutes || 0, week);
/** A contract that begins within a month may have to share it with the one before. */
const partsOf = (emp: Employment, week: number): ContractPart[] =>
  spells(emp).flatMap((x) => contractsBetween(x, x.former || emp.stays?.length ? (x.startDate ?? '1900-01-01') : '1900-01-01', x.former ? x.endDate! : '9999-11-30')).flatMap((c) => [c.from.slice(0, 7), addDays(`${c.from.slice(0, 7)}-28`, 4).slice(0, 7)]).map((from) => ({ from, part: partIn(contractIn(emp, from), from, week) })).filter((p, i, all) => p.part !== all[i - 1]?.part);
const least = (...days: Array<ISODate | null | undefined>): ISODate | null => days.reduce<ISODate | null>((a, b) => (b && (!a || b < a) ? b : a), null);
const offIn = (s: PeriodSummary) => s.timeCompMinutes + paidOut(s, 'payout') + paidOut(s, 'payout50');
const ever = (emp: Employment) => spells(emp).some((x) => x.allIn || !!x.earlier?.some((e) => e.allIn));
/** SQL: this month of zt_periods was approved with an all-in contract, also when it was opened again. */
export const KEPT_ALL_IN = `(coalesce(p.snapshot, p.terms)->'employment'->>'allIn' = 'true' or exists (select 1 from jsonb_array_elements(coalesce(nullif(coalesce(p.snapshot, p.terms)->'employment'->'earlier', 'null'), '[]')) e where e->>'allIn' = 'true' and (e->>'until')::date >= make_date(p.year, p.month, 1)))`;

/** Everybody with an all-in contract in this year. Approved months count as they were approved. */
export async function allInYear(db: DbClient, s: Session, year: number): Promise<AllInYear> {
  const today = toISODate(new Date(), s.org.time_zone);
  const [first, last] = [`${year}-01-01`, `${year}-12-31`];
  const rules = orgRules(s.org);
  const during = ({ startDate, endDate }: Employment) => employedWithin({ startDate, endDate }, first, last);
  const allInDuring = (emp: Employment) => spells(emp).some((x) => during(x) && contractsBetween(x, first, last).some((c) => c.contract.allIn));
  const allIn = (emp: Employment) => (emp.stays?.length ? allInDuring(emp) : contractsBetween(emp, first, last).some((c) => c.contract.allIn));
  const [everybody, present, terms, kept, unpaid] = await Promise.all([
    visibleUsers(db, s.user, { includeInactive: true }),
    visibleUsersBetween(db, s.user, first, last),
    listPayTerms(db, s.org.id),
    // the contract may have been changed since
    db.query<{ user_id: string }>(`select distinct user_id from zt_periods p where org_id = $1 and year = $2 and ${KEPT_ALL_IN}`, [s.org.id, year]),
    db.query<Away>(`select user_id, date_from::text, date_to::text, half_day, minutes from zt_absences where org_id = $1 and type = 'unpaid' and status = 'approved' and deleted_at is null and date_from <= $3::date + 14 and date_to >= $2::date - 14`, [s.org.id, first, last]),
  ]);
  const before = new Set(kept.rows.map((r) => r.user_id));
  const users = present.filter((u) => before.has(u.id) || allIn(userEmployment(u, rules)));
  // somebody who is locked without a last day, or records no times any more, is known up to the last record
  const stopped = users.filter((u) => (!u.active && !userEmployment(u, rules).endDate) || !recordsTime(u)).map((u) => u.id);
  const until = new Map(
    (stopped.length ? (await db.query<{ user_id: string; day: string }>(
      `select user_id, max(day)::text as day from (select user_id, date as day from zt_time_entries where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null
       union all select user_id, least(date_to, $3::date) from zt_absences where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and status = 'approved' and type <> 'unpaid' and date_from <= $3::date) x group by user_id`,
      [s.org.id, stopped, today],
    )).rows : []).map((r) => [r.user_id, r.day]),
  );
  const termsOf = (id: string) => terms.filter((t) => t.userId === id).map(({ userId: _, ...t }) => t);

  const all = await together(db, users, async (d, u): Promise<AllInPerson | null> => {
    const now = userEmployment(u, rules);
    const away = unpaid.rows.filter((a) => a.user_id === u.id);
    const months = await Promise.all(Array.from({ length: 12 }, (_, i) => evaluateUserMonth(d, s.org, u, year, i + 1, { balances: false })));
    const isRecord = (x: DayResult) => x.workedMinutes > 0 || (!((start) => start && x.date < start)(contractAt(now, x.date).trackingStart) && x.date <= today && !!x.absenceType && x.absenceType !== 'unpaid');
    const known = stopped.includes(u.id) ? (until.get(u.id) ?? first) : null;

    const weekly = (c: Employment) => c.weeklyMinutes || 0;
    const mine = termsOf(u.id).map((t) => ({ ...t, part: partIn(contractIn(now, t.from), t.from, rules.normalWeeklyMinutes) }));
    let [flex, changed, any] = [false, null as string | null, false];
    const own = months.map((m, i) => {
      const { from, to } = monthRange(year, i + 1);
      const key = from.slice(0, 7);
      const isKept = m.keptTerms || (!!m.period && isFrozenStatus(m.period.status));
      const then = contractIn(now, key);
      const start = isKept ? m.employment.startDate : then.startDate;
      const end = least(then.endDate, isKept ? m.employment.endDate : null, known);
      const worked = m.summary.days.filter(isRecord).map((x) => x.date);
      const early = !!then.trackingStart && worked.some((x) => x < then.trackingStart!);
      const days = [...eachDay(from, to)].filter((x) => contractOn(m.employment, x).allIn && !(start && x < start) && !(end && x > end) && !(then.trackingStart && x < then.trackingStart && !early));
      const paid = days.map((x) => ({ date: x, contract: contractOn(m.employment, x), part: paidPart(x, contractOn(m.employment, x), away) }));
      const sum = (list: typeof paid) => list.reduce((n, x) => n + x.part, 0);
      if (days.length) any = true;
      if (paid.some((x) => x.contract.gleitzeit)) flex = true;
      const recorded = days.some((x) => worked.includes(x));
      const empty = to < today && !recorded && paid.some((x) => x.part > 0 && x.contract.workDays.includes(isoWeekday(x.date)));
      const covered = from <= today ? inSalary(m.summary, m.employment) : { ot50: 0, ot100: 0, extra: 0 };
      const plain = m.rules.differenceSurcharge === 'low' ? Math.min(covered.extra, covered.difference ?? 0) : 0;
      const t = termsIn(mine, key);
      // hours that were changed since the salary was entered: it is not known what is paid for the new ones
      const outdated = !!t && t.from !== key && days.length > 0 && !days.some((x) => weekly(agreedOn(then, x)) === weekly(((was) => agreedOn(was, salaryDay(was, t.from)))(contractIn(now, t.from))));
      const share = sum(paid) / (diffDays(from, to) + 1);
      return {
        month: key,
        allIn: days.length > 0,
        share: empty ? 0 : share,
        // today is not over yet
        past: !paid.some((x) => x.part > 0 && x.date >= today) ? 1 : Math.min(0.999, sum(paid.filter((x) => x.date <= today)) / sum(paid)),
        hours: { ot50: covered.ot50, ot100: covered.ot100, extra: covered.extra - plain, plain },
        outdated,
        recorded,
        empty,
        open: !m.summary.settlement && covered.ot50 + covered.ot100 + covered.extra > 0,
        off: from <= today ? offIn(m.summary) : 0,
      };
    });
    const some = own.some((m) => m.recorded || m.hours.ot50 + m.hours.ot100 + m.hours.extra + m.hours.plain > 0);
    if (!any && !some) return null;
    const counted = some ? own : own.map((m) => ({ ...m, share: 0 }));
    const check = checkAllIn(counted, mine);
    changed = counted.find((m) => m.outdated && check.missing.includes(m.month))?.month ?? null;
    // overtime that nothing settled stands in the account, where it can be taken as time off in any later month
    const since = own.findIndex((m) => m.open);
    // that may also be in the next year, when the check is done
    const later = since < 0 || last >= today ? [] : await Promise.all(Array.from({ length: Math.min(12, year + 1 < Number(today.slice(0, 4)) ? 12 : Number(today.slice(5, 7))) }, (_, i) => evaluateUserMonth(d, s.org, u, year + 1, i + 1, { balances: false })));
    return {
      userId: u.id,
      name: u.name,
      terms: mine,
      since: check.missing[0] ?? (counted.find((m) => m.share > 0) ?? own.find((m) => m.empty) ?? own.find((m) => m.allIn) ?? own[0]).month,
      nothing: !some,
      empty: some ? own.filter((m) => m.empty).map((m) => m.month) : [],
      changed,
      flex,
      settled: since < 0 ? 0 : own.slice(since).reduce((n, m) => n + m.off, 0) + later.reduce((n, m) => n + offIn(m.summary), 0),
      until: known && known < least(last, today)! ? known : null,
      parts: partsOf(now, rules.normalWeeklyMinutes),
      ...check,
    };
  });
  // what needs a look comes first
  const rank = (p: AllInPerson) => (p.nothing ? 4 : p.missing.length ? 1 : p.worth > p.room ? 0 : p.outlook ? 2 : 3);
  const people = all.filter((p): p is AllInPerson => !!p).sort((a, b) => rank(a) - rank(b) || byName(a, b));
  const listed = new Set(people.map((p) => p.userId));
  const unneeded = everybody.filter((u) => !listed.has(u.id) && !ever(userEmployment(u, rules)) && terms.some((t) => t.userId === u.id));
  const needed = new Set(unneeded.length ? (await db.query<{ user_id: string }>(`select distinct user_id from zt_periods p where org_id = $1 and user_id = any($2::uuid[]) and ${KEPT_ALL_IN}`, [s.org.id, unneeded.map((u) => u.id)])).rows.map((r) => r.user_id) : []);
  return {
    people,
    untimed: everybody.filter((u) => u.active && !listed.has(u.id) && (!recordsTime(u) || u.role === 'payroll') && allInDuring(userEmployment(u, rules))).map((u) => u.name),
    former: unneeded.filter((u) => !needed.has(u.id)).map((u) => ({ userId: u.id, name: u.name, terms: termsOf(u.id), parts: partsOf(userEmployment(u, rules), rules.normalWeeklyMinutes) })),
  };
}
