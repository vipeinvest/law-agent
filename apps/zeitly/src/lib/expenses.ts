import 'server-only';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { EXPENSE_KINDS, expenseRules, expenseRulesSchema, expenseSchema, MAX_RECEIPT, RECEIPT_TYPES, receiptType, repeated, totalOfExpenses, type Expense, type ExpenseKind, type ExpenseRules, type ReceiptType } from '@/domain/expenses';
import { EXPENSE_ITEMS, fmtAmount, isCounted } from '@/domain/pay-items';
import { contractAt } from '@/domain/stays';
import { monthRange, toISODate } from '@/domain/time';
import { firstTripDay } from '@/domain/trips';
import type { ISODate } from '@/domain/types';
import { tk } from '@/i18n/core';
import { ApiError, clean } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { env } from './env';
import { fileSafe } from './export/common';
import { fmtDate } from './format';
import { inTx, lockUsers } from './locks';
import { hello, mailPerson } from './mail-person';
import { userEmployment, type OrgRow, type UserRow } from './org';
import { insertPayItem, lateItems, lockPayItems, payableUsers, payItems, seesPayItems, type LateItems, type PayItem, type Returned } from './pay-items';
import { countEvent, tooMany } from './rate-limit';

interface Row {
  id: string;
  user_id: string;
  date: string;
  kind: ExpenseKind;
  purpose: string;
  amount: string | number;
  mime: ReceiptType | null;
  sha256: string | null;
  refused: string | null;
  paid: boolean;
  settled_on: string | null;
  version: string;
}
const OPEN = `pay_item is null and settled_on is null and refused is null`;
const COLS = `id, user_id, to_char(date, 'YYYY-MM-DD') as date, kind, purpose, amount, mime, sha256, refused, pay_item is not null as paid, to_char(settled_on, 'YYYY-MM-DD') as settled_on, md5(jsonb_build_array(date, kind, purpose, amount, sha256)::text) as version`;
export type OwnedExpense = Expense & { userId: string; sha256: string | null };
const toExpense = (r: Row): OwnedExpense => ({ id: r.id, userId: r.user_id, date: r.date, kind: r.kind, purpose: r.purpose, amount: Number(r.amount), receipt: r.mime, sha256: r.sha256, state: r.paid ? 'paid' : r.settled_on ? 'settled' : r.refused ? 'refused' : 'open', refused: r.refused, settledOn: r.settled_on, version: r.version });
/** For the person and for screens: without what only tells receipts apart. */
export const shown = ({ sha256: _s, userId: _u, ...x }: OwnedExpense): Expense => x;
const logged = (x: Pick<Expense, 'date' | 'kind' | 'amount'> & { receipt: unknown }) => ({ date: x.date, kind: x.kind, amount: x.amount, receipt: !!x.receipt });

/** Expenses of these people, or of everybody, by the day on the receipt. */
export async function listExpenses(db: DbClient, orgId: string, from: ISODate, to: ISODate, userIds: string[] | null = null): Promise<OwnedExpense[]> {
  const { rows } = await db.query<Row>(`select ${COLS} from zt_expenses where org_id = $1 and date between $2 and $3 and ($4::uuid[] is null or user_id = any($4::uuid[])) order by date, created_at, id`, [orgId, from, to, userIds]);
  return rows.map(toExpense);
}

const saveSchema = expenseSchema.extend({
  id: z.string().uuid().optional(),
  request: z.string().uuid().optional(),
  /** Without a new file: whether the one that is there stays. */
  keep: z.boolean().default(true),
});
export type SaveExpense = z.infer<typeof saveSchema>;

/** The form as it comes in: the fields as JSON, and the receipt as a file. */
export async function expenseForm(req: Request): Promise<{ input: SaveExpense; content: Buffer | null }> {
  const max = MAX_RECEIPT + 64 * 1024;
  const tooLarge = () => new ApiError(413, tk('Der Beleg ist größer als 8 MB. Bitte nimm eine kleinere Datei oder ein Foto.'));
  if (Number(req.headers.get('content-length')) > max) throw tooLarge();
  // stops as soon as more comes than allowed: the whole of it would lie in memory otherwise
  let size = 0;
  const counted = req.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform: (chunk, to) => ((size += chunk.byteLength) > max ? to.error(tooLarge()) : to.enqueue(chunk)) }));
  const form = await new Response(counted, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData().catch(() => {
    throw size > max ? tooLarge() : new ApiError(400, 'Ungültiger Request-Body.');
  });
  let data: unknown;
  try {
    data = JSON.parse(String(form.get('data')));
  } catch {
    throw new ApiError(400, 'Ungültiger Request-Body.');
  }
  const p = saveSchema.safeParse(clean(data));
  if (!p.success) throw new ApiError(400, 'Eingaben unvollständig oder ungültig.', p.error.flatten());
  const file = form.get('file');
  if (!file || typeof file === 'string' || !file.size) return { input: p.data, content: null };
  if (file.size > MAX_RECEIPT) throw tooLarge();
  return { input: p.data, content: Buffer.from(await file.arrayBuffer()) };
}

const done = () => new ApiError(409, tk('Die Auslage ist schon abgerechnet. Stimmt etwas nicht, melde dich bitte im Büro.'));

/** An expense is entered or put right; one that was turned down is open again after a change. */
export async function saveExpense(db: Db, s: Session, actor: AuditActor, b: SaveExpense, content: Buffer | null): Promise<Expense> {
  const today = toISODate(new Date(), s.org.time_zone);
  if (b.date > today) throw new ApiError(400, tk('Das Datum auf dem Beleg liegt in der Zukunft.'));
  if (b.date < firstTripDay(today)) throw new ApiError(400, tk('Der Beleg ist älter als ein Jahr. Bitte melde dich dazu im Büro.'));
  const { startDate, endDate } = contractAt(userEmployment(s.user), b.date);
  if ((startDate && b.date < startDate) || (endDate && b.date > endDate)) throw new ApiError(400, tk('An diesem Tag gibt es für dich keinen Vertrag. Bitte prüfe das Datum.'));
  const mime = content && receiptType(content);
  if (content && !mime) throw new ApiError(400, tk('Diese Datei lässt sich nicht als Beleg speichern. Bitte nimm ein Foto (JPEG, PNG) oder ein PDF.'));
  // files fill the database: more than anybody has receipts in a day is refused
  if (content) {
    const wait = await countEvent(db, `expense:${s.user.id}`, { max: 60, windowMinutes: 24 * 60 });
    if (wait) throw tooMany(tk('Das waren heute schon sehr viele Belege.'), wait);
  }
  const file = content && { mime, sha256: createHash('sha256').update(content).digest('hex') };
  return inTx(db, async (c) => {
    await lockUsers(c, [s.user.id]);
    const { rows: found } = await c.query<Row>(`select ${COLS} from zt_expenses where user_id = $1 and ${b.id ? 'id' : 'request'} = $2 for update`, [s.user.id, b.id ?? b.request ?? null]);
    const before = found[0] ? toExpense(found[0]) : null;
    if (b.id && !before) throw new ApiError(404, tk('Diese Auslage gibt es nicht mehr.'));
    const sha256 = file ? file.sha256 : before && b.keep ? before.sha256 : null;
    // the first answer got lost: the form may have been put right since
    if (!b.id && before && before.date === b.date && before.kind === b.kind && before.purpose === b.purpose && before.amount === b.amount && before.sha256 === sha256) return shown(before);
    if (before && (before.state === 'paid' || before.state === 'settled')) throw done();
    // whoever may enter expenses is decided by the company; what is there already can still be put right
    if (!before && (!expenseRules(s.org.settings).on || s.user.role === 'payroll')) throw new ApiError(403, tk('Auslagen werden in deinem Betrieb hier nicht eingetragen.'));
    const values = [s.user.id, b.date, b.kind, b.purpose, b.amount];
    if (before) {
      await c.query(`update zt_expenses set date = $2, kind = $3, purpose = $4, amount = $5, refused = null, updated_at = now() where user_id = $1 and id = $6`, [...values, before.id]);
      if (file || !b.keep) await c.query(`update zt_expenses set mime = $2, size_bytes = $3, sha256 = $4, content = $5 where id = $1`, [before.id, file?.mime ?? null, content?.length ?? null, file?.sha256 ?? null, content]);
    }
    const { rows } = before
      ? await c.query<Row>(`select ${COLS} from zt_expenses where id = $1`, [before.id])
      : await c.query<Row>(`insert into zt_expenses (org_id, user_id, date, kind, purpose, amount, mime, size_bytes, sha256, content, request) values ($6,$1,$2,$3,$4,$5,$7,$8,$9,$10,$11) returning ${COLS}`, [...values, s.org.id, file?.mime ?? null, content?.length ?? null, file?.sha256 ?? null, content, b.request ?? null]);
    const saved = toExpense(rows[0]);
    await audit(c, actor, s.org.id, before ? 'expense.update' : 'expense.create', 'user', s.user.id, before && logged(before), logged(saved));
    return shown(saved);
  });
}

export async function removeExpense(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query<Row>(`select ${COLS} from zt_expenses where user_id = $1 and id = $2 for update`, [s.user.id, id]);
    if (!rows[0]) throw new ApiError(404, tk('Diese Auslage gibt es nicht mehr.'));
    const before = toExpense(rows[0]);
    if (before.state === 'paid' || before.state === 'settled') throw done();
    await c.query(`delete from zt_expenses where id = $1`, [id]);
    await audit(c, actor, s.org.id, 'expense.delete', 'user', s.user.id, logged(before), null);
  });
}

/** The receipt, for the person it belongs to and for those who pay it. */
export async function readReceipt(db: DbClient, s: Session, id: string): Promise<{ content: Buffer; mime: ReceiptType; name: string }> {
  const { rows } = await db.query<{ user_id: string; mime: ReceiptType | null; content: Uint8Array | string | null; date: string; purpose: string }>(`select user_id, mime, content, to_char(date, 'YYYY-MM-DD') as date, purpose from zt_expenses where org_id = $1 and id = $2`, [s.org.id, id]);
  const r = rows[0];
  // whoever may not see it learns nothing, not even that it is there
  if (!r?.content || !r.mime || (r.user_id !== s.user.id && !seesPayItems(s.user))) throw new ApiError(404, tk('Diesen Beleg gibt es nicht mehr.'));
  return { content: bytes(r.content), mime: r.mime, name: `${r.date}_${fileSafe(r.purpose) || 'Beleg'}.${RECEIPT_TYPES[r.mime]}` };
}
const bytes = (c: Uint8Array | string): Buffer => (typeof c === 'string' ? Buffer.from(c.replace(/^\\x/, ''), 'hex') : Buffer.from(c));

/** The receipts of these expenses, one after the other so that they need not fit into memory together. */
export async function* receiptFiles(db: DbClient, list: OwnedExpense[], nameOf: (x: OwnedExpense) => string): AsyncGenerator<{ name: string; content: Uint8Array }> {
  for (const x of list) {
    if (!x.receipt) continue;
    const { rows } = await db.query<{ content: Uint8Array | string | null }>(`select content from zt_expenses where id = $1`, [x.id]);
    if (rows[0]?.content) yield { name: nameOf(x), content: bytes(rows[0].content) };
  }
}

export interface OpenExpense extends Expense {
  userId: string;
  /** Looks like another one, given back or paid ones included. */
  twice: boolean;
}
/** What the office still has to decide on, by person. */
export interface OpenExpenses {
  userId: string;
  name: string;
  expenses: OpenExpense[];
  amount: number;
  /** Has a contract in the month, so that it can be paid with the wage. */
  contract: boolean;
  /** Payroll gets something for the same thing already ("60,00 €"). */
  typed: string | null;
}
const isExpense = (i: PayItem, r: ExpenseRules) => !isCounted(i.allowance) && (/auslage|spesen|\bbelege?\b/i.test(i.label) || (!!r.code && i.code === r.code));

export async function openExpenses(db: DbClient, s: Session, year: number, month: number): Promise<{ people: OpenExpenses[]; /** Given back outside the wage. */ settled: Array<{ id: string; name: string; purpose: string; amount: number; on: string }>; /** With the person, who may put them right. */ returned: Returned[]; /** Earlier months with open expenses ("2026-03"). */ earlier: string[]; log: { month: boolean; year: boolean } }> {
  const { from, to } = monthRange(year, month);
  const rules = expenseRules(s.org.settings);
  const list = await listExpenses(db, s.org.id, from, to);
  const open = list.filter((x) => x.state === 'open');
  // the same receipt may have been handed in for another month or by somebody else
  const { rows: alike } = await db.query<Row>(`select ${COLS} from zt_expenses where org_id = $1 and sha256 = any($2::text[]) and not (date between $3 and $4)`, [s.org.id, open.flatMap((x) => x.sha256 ?? []), from, to]);
  const twice = repeated([...list, ...alike.map(toExpense)]);
  const [payable, items] = [new Set((await payableUsers(db, s, year, month)).map((u) => u.id)), await payItems(db, s, year, month)];
  const { rows: users } = await db.query<Pick<UserRow, 'id' | 'name'>>(`select id, name from zt_users where org_id = $1 and id = any($2::uuid[]) order by lower(name), id`, [s.org.id, [...new Set(list.map((x) => x.userId))]]);
  users.sort(byName);
  const { rows: more } = await db.query<{ m: string }>(`select distinct to_char(date, 'YYYY-MM') as m from zt_expenses where org_id = $1 and date < $2 and ${OPEN} order by m`, [s.org.id, from]);
  const { rows: any } = await db.query(`select 1 from zt_expenses where org_id = $1 and date between $2 and $3 limit 1`, [s.org.id, `${year}-01-01`, `${year}-12-31`]);
  const names = new Map(users.map((u) => [u.id, u.name]));
  return {
    people: users
      .map((u) => {
        const expenses = open.filter((x) => x.userId === u.id).map((x) => ({ ...shown(x), userId: u.id, twice: twice.has(x.id) }));
        const typed = items.filter((i) => i.userId === u.id && isExpense(i, rules)).map((i) => fmtAmount(i.qty, i.unit));
        return { userId: u.id, name: u.name, expenses, amount: totalOfExpenses(expenses), contract: payable.has(u.id), typed: typed.join(' und ') || null };
      })
      .filter((p) => p.expenses.length > 0),
    settled: list.filter((x) => x.state === 'settled').map((x) => ({ id: x.id, name: names.get(x.userId) ?? '', purpose: x.purpose, amount: x.amount, on: x.settledOn! })),
    returned: list.filter((x) => x.state === 'refused').map((x) => ({ id: x.id, text: `${names.get(x.userId) ?? ''}: ${x.purpose}, ${fmtAmount(x.amount, 'eur')}`, reason: `Grund: ${x.refused}`, refused: x.refused })),
    earlier: more.map((r) => r.m),
    log: { month: list.length > 0, year: any.length > 0 },
  };
}

/** An expense as it was looked at. */
const seen = z.object({ id: z.string().uuid(), version: z.string().max(40) });
export const payExpensesSchema = z.object({
  /** With the wage, or given back in cash or by bank transfer today. */
  how: z.enum(['wage', 'direct']),
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
  picks: z.array(z.object({ userId: z.string().uuid(), expenses: z.array(seen).min(1).max(1000) })).min(1).max(5000),
});

/** With the wage one item for each person and month; otherwise only marked, so that nobody pays it a second time. */
export async function payExpenses(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof payExpensesSchema>): Promise<{ count: number; late: LateItems }> {
  const { from, to } = monthRange(b.year, b.month);
  if (b.how === 'wage') {
    const people = await payableUsers(db, s, b.year, b.month);
    if (b.picks.some((p) => !people.some((u) => u.id === p.userId))) throw new ApiError(400, 'Nicht jede der Personen hat in diesem Monat einen Vertrag. Bitte die Seite neu laden.');
  }
  const made = await inTx(db, async (c) => {
    await lockPayItems(c, s.org.id);
    const { rows: org } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 for share`, [s.org.id]);
    const { code } = expenseRules(org[0].settings);
    const made: string[] = [];
    for (const p of b.picks) {
      const known = new Map(p.expenses.map((x) => [x.id, x.version]));
      const { rows } = await c.query<Row>(`select ${COLS} from zt_expenses where org_id = $1 and user_id = $2 and id = any($3::uuid[]) and date between $4 and $5 and ${OPEN} order by id for update`, [s.org.id, p.userId, [...known.keys()], from, to]);
      const list = rows.map(toExpense);
      if (list.length !== p.expenses.length || list.some((x) => x.version !== known.get(x.id))) throw new ApiError(409, 'Die Auslagen haben sich inzwischen geändert. Bitte noch einmal ansehen.');
      const ids = list.map((x) => x.id);
      const qty = totalOfExpenses(list);
      if (b.how === 'direct') {
        await c.query(`update zt_expenses set settled_on = $2 where id = any($1::uuid[])`, [ids, toISODate(new Date(), s.org.time_zone)]);
        await audit(c, actor, s.org.id, 'expense.settle', 'user', p.userId, null, { year: b.year, month: b.month, amount: qty, expenses: ids.length });
        continue;
      }
      const item = { label: 'Auslagenersatz', code, qty, unit: 'eur' as const, allowance: EXPENSE_ITEMS };
      const { rows: saved } = await insertPayItem(c, s, p.userId, b.year, b.month, item);
      made.push(String(saved[0].id));
      await c.query(`update zt_expenses set pay_item = $2 where id = any($1::uuid[])`, [ids, saved[0].id]);
      await audit(c, actor, s.org.id, 'pay_item.create', 'user', p.userId, null, { year: b.year, month: b.month, ...item, expenses: ids.length });
    }
    return made;
  });
  return { count: b.picks.length, late: made.length ? await lateItems(db, s, b.year, b.month, made) : null };
}

export const reopenExpenseSchema = z.object({ id: z.string().uuid(), /** The reason that stood there; null for one that was marked as paid. */ refused: z.string().nullable() });
/** Marked as paid or turned down by mistake: open again. */
export async function reopenExpense(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof reopenExpenseSchema>): Promise<void> {
  const { rows } = await db.query<Row>(`update zt_expenses set settled_on = null, refused = null where org_id = $1 and id = $2 and refused is not distinct from $3::text and (settled_on is not null or refused is not null) returning ${COLS}`, [s.org.id, b.id, b.refused]);
  if (!rows[0]) throw new ApiError(409, 'An der Auslage hat sich inzwischen etwas geändert. Bitte die Seite neu laden.');
  await audit(db, actor, s.org.id, 'expense.reopen', 'user', rows[0].user_id, null, logged(toExpense(rows[0])));
}

export const refuseExpenseSchema = seen.extend({ reason: z.string().trim().min(1).max(300) });
/** Turned down; the person reads why and can put it right. */
export async function refuseExpense(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof refuseExpenseSchema>): Promise<{ told: boolean }> {
  const x = await inTx(db, async (c) => {
    const { rows } = await c.query<Row>(`select ${COLS} from zt_expenses where org_id = $1 and id = $2 and ${OPEN} for update`, [s.org.id, b.id]);
    if (rows[0]?.version !== b.version) throw new ApiError(409, 'Die Auslage wurde inzwischen geändert. Bitte noch einmal ansehen.');
    await c.query(`update zt_expenses set refused = $2, updated_at = now() where id = $1`, [b.id, b.reason]);
    return toExpense(rows[0]);
  });
  await audit(db, actor, s.org.id, 'expense.refuse', 'user', x.userId, logged(x), { reason: b.reason });
  const { rows: users } = await db.query<UserRow>(`select * from zt_users where id = $1`, [x.userId]);
  if (!users[0]?.active || !users[0].email || x.userId === s.user.id) return { told: x.userId === s.user.id };
  const sent = await mailPerson(
    s.org,
    users[0],
    'expense_refused',
    (t) => ({
      subject: `${t('Eine Auslage wurde nicht übernommen')} – ${s.org.name}`,
      title: t('Eine Auslage wurde nicht übernommen'),
      text: [hello(users[0].name, t), t('{name} hat deine Auslage vom {date} über {amount} nicht übernommen:', { name: s.user.name, date: fmtDate(x.date, {}, t), amount: fmtAmount(x.amount, 'eur') }), `„${b.reason}“`, t('Du kannst die Auslage unter „Auslagen“ richtigstellen, dann wird sie noch einmal geprüft.')].join('\n\n'),
      button: t('Auslage ansehen'),
    }),
    { link: `${env.appUrl}/app/auslagen?m=${x.date.slice(0, 7)}`, replyTo: s.user.email ?? undefined },
  ).catch(() => ({ ok: false }));
  return { told: sent.ok };
}

export const saveExpenseRulesSchema = expenseRulesSchema;
export async function saveExpenseRules(db: Db, s: Session, actor: AuditActor, rules: ExpenseRules): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query<Pick<OrgRow, 'settings'>>(`select settings from zt_orgs where id = $1 for update`, [s.org.id]);
    await c.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('expenses', $2::jsonb), updated_at = now() where id = $1`, [s.org.id, JSON.stringify(rules)]);
    await audit(c, actor, s.org.id, 'org.expenses', 'org', s.org.id, { expenses: expenseRules(rows[0].settings) }, { expenses: rules });
  });
}
