import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { checkAllIn, partOf, type AllInCheck, type AllInMonth, type PayTerms } from '@/domain/all-in';
import { contractOn, contractsBetween } from '@/domain/contract';
import { paidOut } from '@/domain/settlement';
import { diffDays, eachDay, monthRange, toISODate } from '@/domain/time';
import type { Employment } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { together } from './batch';
import { inSalary } from './export/wages';
import { orgRules, userEmployment, type OrgRow } from './org';
import { evaluateUserMonth } from './period';
import { recordsTime, visibleUsers, visibleUsersBetween } from './repo';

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

const NONE = { ot50: 0, ot100: 0, extra: 0 };
interface Month extends AllInMonth {
  /** Something was recorded: work, or an absence that is paid. */
  recorded: boolean;
  /** Over, under an all-in contract and paid, but with nothing on record. */
  empty: boolean;
  /** Time off and credit paid out in a month in which overtime stands in the time account as well. */
  settled: number;
}

export interface AllInPerson extends AllInCheck {
  userId: string;
  name: string;
  terms: PayTerms[];
  /** Month that a first salary counts from. */
  since: string;
  /** Nothing is on record in this year. */
  nothing: boolean;
  /** Months that are over and have no records. Their overtime is not known, so their salary is no room for it either. */
  empty: string[];
  /** Has a contract with flexitime, where credit left at the end of the period may be overtime as well. */
  flex: boolean;
  /** Time off and credit paid out, in minutes, that may have settled some of the overtime already. */
  settled: number;
  /** Hours of the latest contract as part of full time. */
  part: number;
}
export interface AllInYear {
  people: AllInPerson[];
  /** All-in, but no times are recorded for them. */
  untimed: string[];
  /** A salary is on record, but nobody has an all-in contract for it any more. */
  former: Array<{ userId: string; name: string; terms: PayTerms[] }>;
}

/** Everybody with an all-in contract in this year. Approved months count as they were approved. */
export async function allInYear(db: DbClient, s: Session, year: number): Promise<AllInYear> {
  const today = toISODate(new Date(), s.org.time_zone);
  const [first, last] = [`${year}-01-01`, `${year}-12-31`];
  const rules = orgRules(s.org);
  const allIn = (emp: Employment) => contractsBetween(emp, first, last).some((c) => c.contract.allIn);
  const [everybody, present, terms, frozen, unpaid] = await Promise.all([
    visibleUsers(db, s.user, { includeInactive: true }),
    visibleUsersBetween(db, s.user, first, last),
    listPayTerms(db, s.org.id),
    // the contract may have been changed since
    db.query<{ user_id: string }>(`select distinct user_id from zt_periods where org_id = $1 and year = $2 and (snapshot->'employment'->>'allIn' = 'true' or snapshot->'employment'->'earlier' @> '[{"allIn":true}]')`, [s.org.id, year]),
    db.query<{ user_id: string; date_from: string; date_to: string; half_day: boolean }>(`select user_id, date_from::text, date_to::text, half_day from zt_absences where org_id = $1 and type = 'unpaid' and status = 'approved' and deleted_at is null and date_from <= $3 and date_to >= $2`, [s.org.id, first, last]),
  ]);
  const before = new Set(frozen.rows.map((r) => r.user_id));
  const users = present.filter((u) => before.has(u.id) || (recordsTime(u) && allIn(userEmployment(u, rules))));
  const termsOf = (id: string) => terms.filter((t) => t.userId === id).map(({ userId: _, ...t }) => t);

  const all = await together(db, users, async (d, u): Promise<AllInPerson | null> => {
    const now = userEmployment(u, rules);
    let flex = false;
    const away = unpaid.rows.filter((a) => a.user_id === u.id);
    const months = await Promise.all(
      Array.from({ length: 12 }, async (_, i): Promise<Month> => {
        const { from, to } = monthRange(year, i + 1);
        const { summary, employment, rules: own } = await evaluateUserMonth(d, s.org, u, year, i + 1, { balances: false });
        const early = summary.days.some((x) => now.trackingStart && x.date < now.trackingStart && x.workedMinutes > 0);
        let [paid, gone, hours, count] = [0, 0, 0, 0];
        for (const date of eachDay(from, to)) {
          const c = contractOn(employment, date);
          if (!c.allIn || (now.startDate && date < now.startDate) || (now.endDate && date > now.endDate)) continue;
          if (now.trackingStart && date < now.trackingStart && !early) continue;
          if (c.gleitzeit) flex = true;
          const day = Math.max(0, away.reduce((n, a) => n - (a.date_from <= date && date <= a.date_to ? (a.half_day ? 0.5 : 1) : 0), 1));
          paid += day;
          if (date <= today) gone += day;
          hours += c.weeklyMinutes;
          count++;
        }
        const recorded = summary.days.some((x) => x.workedMinutes > 0 || (!x.beforeAccount && x.date <= today && !!x.absenceType && x.absenceType !== 'unpaid'));
        const covered = count && from <= today ? inSalary(summary, employment) : NONE;
        return {
          month: from.slice(0, 7),
          share: paid / (diffDays(from, to) + 1),
          past: to < today ? 1 : paid ? Math.min(gone / paid, now.endDate && now.endDate < today ? 1 : 0.999) : 0,
          part: count ? partOf(hours / count, own.normalWeeklyMinutes) : 1,
          hours: { ot50: covered.ot50, ot100: covered.ot100, extra: covered.extra },
          recorded,
          empty: to < today && !recorded && paid > 0,
          settled: count && !summary.settlement ? summary.timeCompMinutes + paidOut(summary, 'payout') + paidOut(summary, 'payout50') : 0,
        };
      }),
    );
    const own = months.filter((m) => m.share > 0);
    if (!own.length) return null;
    const lastRecorded = months.findLastIndex((m) => m.recorded);
    const nothing = !own.some((m) => m.recorded);
    // somebody who is locked without a last day earns nothing after the last record
    const counted = months.map((m, i) => (nothing || m.empty || (!u.active && !now.endDate && i > lastRecorded) ? { ...m, share: 0 } : m));
    const mine = termsOf(u.id);
    return {
      userId: u.id,
      name: u.name,
      terms: mine,
      since: (counted.find((m) => m.share > 0) ?? own[0]).month,
      nothing,
      empty: months.filter((m) => m.empty).map((m) => m.month),
      flex,
      settled: months.reduce((n, m) => n + m.settled, 0),
      part: own[own.length - 1].part,
      ...checkAllIn(counted, mine),
    };
  });
  // what needs a look comes first
  const rank = (p: AllInPerson) => (p.nothing ? 4 : p.missing.length ? 1 : p.worth > p.room ? 0 : p.outlook ? 2 : 3);
  const people = all.filter((p): p is AllInPerson => !!p).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'de'));
  const listed = new Set(people.map((p) => p.userId));
  const ever = (emp: Employment) => emp.allIn || !!emp.earlier?.some((e) => e.allIn);
  return {
    people,
    untimed: everybody.filter((u) => !listed.has(u.id) && u.active && !recordsTime(u) && allIn(userEmployment(u, rules))).map((u) => u.name),
    former: everybody.filter((u) => !listed.has(u.id) && !ever(userEmployment(u, rules)) && terms.some((t) => t.userId === u.id)).map((u) => ({ userId: u.id, name: u.name, terms: termsOf(u.id) })),
  };
}
