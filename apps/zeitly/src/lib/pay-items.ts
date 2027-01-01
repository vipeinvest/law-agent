import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { PAY_UNITS, type PayUnit } from '@/domain/pay-items';
import { employedWithin } from '@/domain/stays';
import { monthRange, toISODate } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { isAdmin, type Session } from './auth';
import { inTx } from './locks';
import type { UserRow } from './org';
import { prevMonth } from './period';
import { visibleUsers } from './repo';

/** What payroll gets for a person and month besides hours and days: a bonus, kilometres, a deduction. */
export interface PayItem {
  id: string;
  userId: string;
  pn: string;
  name: string;
  year: number;
  month: number;
  label: string;
  code: string;
  qty: number;
  unit: PayUnit;
  /** Payroll has it: it stays, and is countered by another item if it was wrong. */
  reported: boolean;
  /** Counted from the records: the allowance it came from. */
  allowance: string | null;
}

/** Amounts are for admins and payroll; managers do not see them. */
export const seesPayItems = (user: Pick<UserRow, 'role'>): boolean => isAdmin(user) || user.role === 'payroll';

interface Row {
  id: string;
  user_id: string;
  pn: string | null;
  name: string;
  year: number;
  month: number;
  label: string;
  code: string;
  qty: string | number;
  unit: PayUnit;
  reported: boolean;
  allowance: string | null;
}
const COLS = `i.id, i.user_id, u.personnel_no as pn, u.name, i.year, i.month, i.label, i.code, i.qty, i.unit, i.reported_at is not null as reported, i.allowance`;
const FROM = `zt_pay_items i join zt_users u on u.id = i.user_id`;
const toItem = (r: Row): PayItem => ({ id: r.id, userId: r.user_id, pn: r.pn ?? '', name: r.name, year: r.year, month: r.month, label: r.label, code: r.code, qty: Number(r.qty), unit: r.unit, reported: r.reported, allowance: r.allowance });

export async function payItems(db: DbClient, s: Session, year: number, month: number, userIds?: string[]): Promise<PayItem[]> {
  if (!seesPayItems(s.user)) return [];
  const { rows } = await db.query<Row>(`select ${COLS} from ${FROM} where i.org_id = $1 and i.year = $2 and i.month = $3 and ($4::uuid[] is null or i.user_id = any($4::uuid[])) order by lower(u.name), u.id, i.created_at, i.code, i.label, i.id`, [s.org.id, year, month, userIds ?? null]);
  return rows.sort(byName).map(toItem);
}

/**
 * Items of earlier months that payroll was not told yet: like the difference of a corrected month, they go along with
 * the next files. Counted from the first time the company handed anything over; one that never marks a month has none.
 */
export async function latePayItems(db: DbClient, s: Session, run: { year: number; month: number }, userIds?: string[]): Promise<PayItem[]> {
  if (!seesPayItems(s.user)) return [];
  const { rows } = await db.query<Row>(
    `with told as (
       select year * 100 + month as ym, reported_at as at from zt_payroll_reports where org_id = $1
       union all select year * 100 + month, exported_at from zt_periods where org_id = $1 and status = 'exported'
       union all select year * 100 + month, reported_at from zt_pay_items where org_id = $1 and reported_at is not null
     )
     select ${COLS} from ${FROM}
      where i.org_id = $1 and i.reported_at is null and i.year * 100 + i.month < $2 and ($3::uuid[] is null or i.user_id = any($3::uuid[]))
        and exists (select 1 from told where told.ym >= i.year * 100 + i.month or told.at <= i.created_at)
      order by i.year, i.month, lower(u.name), u.id, i.created_at, i.code, i.label, i.id`,
    [s.org.id, run.year * 100 + run.month, userIds ?? null],
  );
  return rows.sort((a, b) => a.year - b.year || a.month - b.month || byName(a, b)).map(toItem);
}

/** The files of the month are likely out already: `next` the items go along with the next ones, `again` they have to be loaded again. */
/** Given back by the office, or closed without paying; it can be opened again there. */
export interface Returned {
  id: string;
  text: string;
  reason: string;
  /** The reason itself, null for one that was closed: opened again only as it was looked at. */
  refused: string | null;
}

export type LateItems = 'next' | 'again' | null;
export async function lateItems(db: DbClient, s: Session, year: number, month: number, made: string[]): Promise<LateItems> {
  const today = toISODate(new Date(), s.org.time_zone);
  const [py, pm] = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const [ny, nm] = month === 12 ? [year + 1, 1] : [year, month + 1];
  if ((await latePayItems(db, s, { year: ny, month: nm })).some((i) => made.includes(i.id))) return 'next';
  return year * 100 + month < py * 100 + pm ? 'again' : null;
}

/** The items in the files of a month that payroll was not told yet. */
export const openPayItems = (month: PayItem[], late: PayItem[]): string[] => [...month, ...late].filter((i) => !i.reported).map((i) => i.id);

/** For managers, who get files without them: whether there are any for these people. */
export async function hasPayItems(db: DbClient, orgId: string, year: number, month: number, userIds: string[]): Promise<boolean> {
  return !!(await db.query(`select 1 from zt_pay_items where org_id = $1 and year = $2 and month = $3 and user_id = any($4::uuid[]) limit 1`, [orgId, year, month, userIds])).rows.length;
}

/** What became of the items that the files held. */
export interface ReportedItems {
  items: number;
  /** Removed since the files were made: payroll would book them all the same. */
  gone: number;
  /** Handed over by somebody else already. */
  again: number;
}

/** Marks what the files held as handed over; whatever was added since stays open. */
export async function reportPayItems(db: DbClient, s: Session, ids: string[]): Promise<ReportedItems> {
  const sent = new Set(ids);
  if (!sent.size || !seesPayItems(s.user)) return { items: 0, gone: 0, again: 0 };
  const items = (await db.query(`update zt_pay_items set reported_at = now(), reported_by = $3 where org_id = $1 and id = any($2::uuid[]) and reported_at is null returning id`, [s.org.id, [...sent], s.user.id])).rows.length;
  const there = (await db.query(`select 1 from zt_pay_items where org_id = $1 and id = any($2::uuid[])`, [s.org.id, [...sent]])).rows.length;
  return { items, gone: sent.size - there, again: there - items };
}

/** Everybody with a contract in the month, people who left meanwhile included, and whoever has an item in it that may need a counter entry. */
export async function payableUsers(db: DbClient, s: Session, year: number, month: number): Promise<UserRow[]> {
  const { from, to } = monthRange(year, month);
  const has = new Set((await payItems(db, s, year, month)).map((i) => i.userId));
  return (await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => has.has(u.id) || (u.role !== 'payroll' && (u.active || !!u.employment?.endDate) && employedWithin(u.employment ?? {}, from, to)));
}

export const payItemSchema = z.object({
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
  userIds: z.array(z.string().uuid()).min(1).max(5000),
  label: z.string().trim().min(1).max(80),
  code: z.string().trim().max(20).default(''),
  qty: z.number().min(-1_000_000).max(1_000_000).refine((n) => Math.round(n * 100) !== 0),
  /** The same for every try to save one form, so that a second one after a lost answer enters nothing twice. */
  request: z.string().uuid().optional(),
  unit: z.enum(Object.keys(PAY_UNITS) as [PayUnit, ...PayUnit[]]),
});

export const insertPayItem = (c: DbClient, s: Session, userId: string, year: number, month: number, i: Pick<PayItem, 'label' | 'code' | 'qty' | 'unit'> & { request?: string; allowance?: string | null }) =>
  c.query(`insert into zt_pay_items (org_id, user_id, year, month, label, code, qty, unit, created_by, request, allowance) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (user_id, request) do nothing returning id`, [s.org.id, userId, year, month, i.label, i.code, Math.round(i.qty * 100) / 100, i.unit, s.user.id, i.request ?? null, i.allowance ?? null]);

/** Whatever is entered for several people out of what is there already: one after the other. */
export const lockPayItems = (c: DbClient, orgId: string) => c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`pay-items:${orgId}`]);

/** One item for one person or the same for several. */
export async function addPayItems(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof payItemSchema>): Promise<number> {
  const people = await payableUsers(db, s, b.year, b.month);
  const ids = [...new Set(b.userIds)];
  if (ids.some((id) => !people.some((u) => u.id === id))) throw new ApiError(400, 'In diesem Monat hat nicht jede der Personen einen Vertrag. Bitte die Seite neu laden.');
  await inTx(db, async (c) => {
    for (const id of ids) {
      if (!(await insertPayItem(c, s, id, b.year, b.month, b)).rows.length) continue;
      await audit(c, actor, s.org.id, 'pay_item.create', 'user', id, null, { year: b.year, month: b.month, label: b.label, code: b.code, qty: b.qty, unit: b.unit });
    }
  });
  return ids.length;
}

/** The items of the month before once more, without those that are there already and people who left. What was counted from the records is counted anew. */
export async function copyPayItems(db: Db, s: Session, actor: AuditActor, year: number, month: number): Promise<{ count: number; left: number; counted: number }> {
  const people = new Set((await payableUsers(db, s, year, month)).map((u) => u.id));
  const [py, pm] = prevMonth(year, month);
  return inTx(db, async (c) => {
    await lockPayItems(c, s.org.id); // two clicks at once must not copy twice
    const key = (i: PayItem) => JSON.stringify([i.userId, i.label.toLowerCase(), i.code, i.unit]);
    const there = new Set((await payItems(c, s, year, month)).map(key));
    const before = await payItems(c, s, py, pm);
    const all = before.filter((i) => !i.allowance);
    const items = all.filter((i) => people.has(i.userId) && !there.has(key(i)));
    for (const i of items) {
      await insertPayItem(c, s, i.userId, year, month, i);
      await audit(c, actor, s.org.id, 'pay_item.create', 'user', i.userId, null, { year, month, label: i.label, code: i.code, qty: i.qty, unit: i.unit, copied: true });
    }
    return { count: items.length, left: all.length - items.length, counted: before.length - all.length };
  });
}

/** Takes an item out again. The days and nights of the same journeys only go together, so that the journeys are open again. */
export async function removePayItem(db: Db, s: Session, actor: AuditActor, id: string): Promise<{ labels: string[] }> {
  return inTx(db, async (c) => {
    await lockPayItems(c, s.org.id);
    const { rows: pairs } = await c.query<{ day_item: string | null; night_item: string | null }>(`select distinct day_item, night_item from zt_journeys where org_id = $1 and (day_item = $2 or night_item = $2)`, [s.org.id, id]);
    const ids = [...new Set([id, ...pairs.flatMap((p) => [p.day_item, p.night_item])])].filter((x) => x !== null);
    const { rows: there } = await c.query<{ reported: boolean }>(`select reported_at is not null as reported from zt_pay_items where org_id = $1 and id = any($2::uuid[]) order by id for update`, [s.org.id, ids]);
    if (there.some((i) => i.reported)) throw new ApiError(409, 'Das hat die Lohnverrechnung schon. Bitte mit einem zweiten Eintrag mit Minus ausgleichen.');
    const { rows } = await c.query<Row>(`delete from zt_pay_items i using zt_users u where u.id = i.user_id and i.org_id = $1 and i.id = any($2::uuid[]) and i.reported_at is null returning ${COLS}`, [s.org.id, ids]);
    if (!rows.length) throw new ApiError(404, 'Nicht gefunden.');
    for (const i of rows.map(toItem)) await audit(c, actor, s.org.id, 'pay_item.delete', 'user', i.userId, { year: i.year, month: i.month, label: i.label, code: i.code, qty: i.qty, unit: i.unit }, null);
    return { labels: rows.map((i) => i.label) };
  });
}

/** What was entered lately, to choose from instead of typing it again. */
export async function knownPayItems(db: DbClient, orgId: string): Promise<Array<Pick<PayItem, 'label' | 'code' | 'unit'>>> {
  const { rows } = await db.query<Pick<PayItem, 'label' | 'code' | 'unit'>>(`select label, code, unit from (select distinct on (lower(label)) label, code, unit, created_at from zt_pay_items where org_id = $1 order by lower(label), created_at desc) x order by created_at desc limit 40`, [orgId]);
  return rows;
}
