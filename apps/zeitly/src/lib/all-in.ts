import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { checkAllIn, type AllInCheck, type AllInMonth, type PayTerms } from '@/domain/all-in';
import { contractsBetween } from '@/domain/contract';
import { addDays, diffDays, monthRange, toISODate } from '@/domain/time';
import type { Employment, ISODate } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { together } from './batch';
import { inSalary } from './export/wages';
import { orgRules, userEmployment, type OrgRow } from './org';
import { evaluateUserMonth } from './period';
import { recordsTime, visibleUsersBetween } from './repo';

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

/** Part of a month in which the salary holds the overtime. */
function shareOf(emp: Employment, from: ISODate, to: ISODate): number {
  const spans = contractsBetween(emp, from, to);
  const days = spans.reduce((n, c, i) => {
    if (!c.contract.allIn) return n;
    const [first, next] = [emp.startDate && emp.startDate > c.from ? emp.startDate : c.from, spans[i + 1]?.from ?? addDays(to, 1)];
    const end = emp.endDate && emp.endDate < next ? addDays(emp.endDate, 1) : next;
    return n + Math.max(0, diffDays(first, end));
  }, 0);
  return days / (diffDays(from, to) + 1);
}

export interface AllInPerson extends AllInCheck {
  userId: string;
  name: string;
  terms: PayTerms[];
  /** First month of the year with an all-in contract, and the first of them that has records when that is a later one. */
  since: string;
  recordedFrom: string | null;
  /** Has a contract with flexitime, where credit left at the end of the period may be overtime as well. */
  flex: boolean;
}

/** Everybody with an all-in contract in this year. Approved months count as they were approved. */
export async function allInYear(db: DbClient, s: Session, year: number): Promise<AllInPerson[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const [first, last] = [`${year}-01-01`, `${year}-12-31`];
  const rules = orgRules(s.org);
  const users = (await visibleUsersBetween(db, s.user, first, last)).filter((u) => recordsTime(u) && contractsBetween(userEmployment(u, rules), first, last).some((c) => c.contract.allIn));
  const terms = await listPayTerms(db, s.org.id, users.map((u) => u.id));
  const all = await together(db, users, async (d, u): Promise<AllInPerson | null> => {
    const emp = userEmployment(u, rules);
    const all = await Promise.all(
      Array.from({ length: 12 }, async (_, i): Promise<AllInMonth & { idle?: boolean }> => {
        const { from, to } = monthRange(year, i + 1);
        const key = from.slice(0, 7);
        const none = { ot50: 0, ot100: 0, extra: 0 };
        const share = shareOf(emp, from, to);
        if (from > today || !share) return { month: key, share, past: from > today ? 0 : 1, hours: none };
        const { summary, employment } = await evaluateUserMonth(d, s.org, u, year, i + 1);
        const covered = inSalary(summary, employment);
        const idle = to < today && summary.days.every((x) => !x.workedMinutes && (!x.absenceType || x.beforeAccount));
        return { month: key, share, idle, past: to < today ? 1 : diffDays(from, today) / (diffDays(from, to) + 1), hours: { ot50: covered.ot50, ot100: covered.ot100, extra: covered.extra } };
      }),
    );
    const since = all.find((m) => m.share > 0)?.month;
    if (!since) return null;
    // months from before the company used Fairhours say nothing: their overtime is not known, so their salary is no room for it
    const first = all.findIndex((m) => m.share > 0 && !m.idle);
    const months = all.map((m, i) => (first < 0 || i < first ? { ...m, share: 0 } : m));
    const recordedFrom = first < 0 ? null : all[first].month;
    const flex = contractsBetween(emp, `${year}-01-01`, `${year}-12-31`).some((c) => c.contract.allIn && c.contract.gleitzeit);
    const own = terms.filter((t) => t.userId === u.id).map(({ userId: _, ...t }) => t);
    return { userId: u.id, name: u.name, terms: own, since, recordedFrom, flex, ...checkAllIn(months, own) };
  });
  // what needs a look comes first
  const rank = (p: AllInPerson) => (p.missing.length ? 1 : p.worth > p.room ? 0 : p.outlook ? 2 : 3);
  return all.filter((p): p is AllInPerson => !!p).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'de'));
}
