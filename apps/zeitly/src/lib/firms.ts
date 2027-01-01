import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { monthRange } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { canSeePayroll, type Session } from './auth';
import { orgFileName, payrollFiles } from './export/payroll-files';
import { latePayItems, openPayItems, payItems, seesPayItems, type ReportedItems } from './pay-items';
import type { ZipEntry } from './export/zip';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { hadToRecord } from './period';
import { markExported, payrollCorrections, type ReportedPeriod } from './payroll-report';
import { isFrozenStatus, isLockedStatus, visibleUsersBetween, type PeriodRow } from './repo';
import { contractIn } from '@/domain/stays';

/** One person's account in one company. */
export interface Account {
  user: UserRow;
  org: OrgRow;
  /** Nobody has ever signed in with it: the company may have entered the address by mistake. */
  isNew: boolean;
}

/** The confirmed mailbox, as long as the account still has it. */
const mailboxOf = (s: Session) => (s.confirmedEmail && s.confirmedEmail === s.user.email ? s.confirmedEmail : null);
const IN_USE = `zt_users u join zt_orgs o on o.id = u.org_id where u.email = $1 and u.active and u.deleted_at is null and o.deleted_at is null`;

/**
 * The accounts of the person who is signed in, in all companies, the last used first. They belong together by the
 * mailbox that was confirmed at the login, not by the address an admin entered since.
 */
export async function accountsOf(db: DbClient, s: Session): Promise<Account[]> {
  const own = [{ user: s.user, org: s.org, isNew: false }];
  const email = mailboxOf(s);
  if (!email) return own;
  const { rows: users } = await db.query<UserRow>(`select u.* from ${IN_USE} order by u.last_login_at desc nulls last, u.created_at`, [email]);
  if (users.length < 2) return own;
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where id = any($1::uuid[])`, [users.map((u) => u.org_id)]);
  return users.map((user) => ({ user, org: orgs.find((o) => o.id === user.org_id)!, isNew: !user.last_login_at }));
}

/** For the menu: whether there is anything to change to. Runs with every page, so without the companies themselves. */
export async function hasSeveralAccounts(db: DbClient, s: Session): Promise<boolean> {
  const email = mailboxOf(s);
  return !!email && (await db.query(`select 1 from ${IN_USE} limit 2`, [email])).rows.length > 1;
}

/** One of the person's own accounts, or 404. */
export async function ownAccount(db: DbClient, s: Session, userId: string): Promise<Account> {
  const found = (await accountsOf(db, s)).find((a) => a.user.id === userId);
  if (!found) throw new ApiError(404, 'Firma nicht gefunden. Bitte die Seite neu laden oder dich neu anmelden.');
  return found;
}

/** "Not my company": only for payroll, and only as long as nobody has ever signed in there with it. */
export async function declineFirm(db: Db, s: Session, userId: string, ip: string | null): Promise<void> {
  const a = await ownAccount(db, s, userId);
  if (!a.isNew || a.user.role !== 'payroll') throw new ApiError(409, 'Diese Firma hast du schon geöffnet. Den Zugang beendet die Firma selbst.');
  await db.tx(async (c) => {
    const { rows } = await c.query(`update zt_users set active = false, updated_at = now() where id = $1 and active and last_login_at is null returning id`, [a.user.id]);
    if (!rows.length) return;
    await c.query(`update zt_orgs set payroll_email = null where id = $1 and lower(payroll_email) = $2`, [a.org.id, a.user.email]);
    await audit(c, { id: a.user.id, email: a.user.email, ip }, a.org.id, 'user.decline', 'user', a.user.id, { active: true }, { active: false });
  });
}

/** Reads and exports with the rights of the account, as if it was signed in with. */
const sessionOf = (a: Account): Session => ({ user: a.user, org: a.org, sessionId: 'firms' });
export const seesPayroll = (a: Account) => !a.isNew && canSeePayroll(a.user);

export interface FirmMonth {
  /** People whose month needs an approval, and how many of them are approved or handed over. */
  people: number;
  approved: number;
  submitted: number;
  /** Months handed over before that have other figures now. */
  corrections: number;
  /** Asked by payroll about this month and not answered yet. */
  questions: number;
  /** Opened again after they were handed over, not approved yet. */
  waiting: number;
  /** ready: approved as a whole, not handed over yet (or corrections are) */
  state: 'ready' | 'open' | 'done' | 'none';
  /** Approved in this month and never handed over. */
  fresh: number;
  /** When the last approval of this month was. */
  lastApproval: string | null;
  /** What the files hold and payroll was not told yet. */
  approvals: ReportedPeriod[];
  /** Pay items payroll was not told yet. */
  items: string[];
}

/** How far one company is with a month, by the same people as its export page. */
export async function firmMonth(db: DbClient, a: Account, year: number, month: number): Promise<FirmMonth> {
  const { from, to } = monthRange(year, month);
  const users = await visibleUsersBetween(db, a.user, from, to);
  const ids = users.map((u) => u.id);
  const { rows: periods } = await db.query<Pick<PeriodRow, 'id' | 'user_id' | 'status' | 'approved_at'>>(`select id, user_id, status, approved_at from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and year = $3 and month = $4`, [a.org.id, ids, year, month]);
  const { rows: booked } = await db.query<{ user_id: string }>(`select distinct user_id from zt_time_entries where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and date between $3 and $4`, [a.org.id, ids, from, to]);
  const rules = orgRules(a.org);
  const status = new Map(periods.map((p) => [p.user_id, p.status]));
  const has = new Set(booked.map((r) => r.user_id));
  // the same people as `needsApproval`, without calculating their months
  const people = users.filter((u) => isLockedStatus(status.get(u.id)) || status.get(u.id) === 'reopened' || has.has(u.id) || hadToRecord(contractIn(userEmployment(u, rules), from.slice(0, 7)), u, from, to));
  const corrected = await payrollCorrections(db, sessionOf(a));
  const approved = people.filter((u) => isFrozenStatus(status.get(u.id))).length;
  const corrections = corrected.months.filter((m) => m.rows.length).length;
  const approvals = new Map([...periods.flatMap((p) => (p.status === 'approved' ? [[p.id, p.approved_at!] as const] : [])), ...corrected.months.map((m) => [m.id, m.approvedAt] as const)]);
  const items = openPayItems(await payItems(db, sessionOf(a), year, month), await latePayItems(db, sessionOf(a), { year, month }));
  const waits = periods.filter((p) => p.status === 'approved');
  const known = new Set(corrected.months.map((m) => m.id));
  return {
    people: people.length,
    approved,
    submitted: people.filter((u) => status.get(u.id) === 'submitted').length,
    corrections,
    questions: seesPayItems(a.user) ? (await db.query(`select 1 from zt_payroll_questions where org_id = $1 and year = $2 and month = $3 and answer is null`, [a.org.id, year, month])).rows.length : 0,
    waiting: corrected.waiting.length,
    state: approved < people.length ? 'open' : items.length || waits.length || corrections ? 'ready' : people.length ? 'done' : 'none',
    fresh: waits.filter((p) => !known.has(p.id)).length,
    lastApproval: waits.map((p) => new Date(p.approved_at!).toISOString()).sort().pop() ?? null,
    approvals: [...approvals].map(([id, approvedAt]) => ({ id, approvedAt })),
    items,
  };
}

/** Runs through a list a few at a time, so that one page does not take all connections. */
export async function inTurns<T, R>(items: T[], fn: (item: T) => Promise<R>, size = 3): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** How many companies one ZIP holds at most. */
export const MAX_FIRMS = 40;

async function payrollAccounts(db: DbClient, s: Session, userIds: string[]): Promise<Account[]> {
  const accounts = (await accountsOf(db, s)).filter((a) => userIds.includes(a.user.id) && seesPayroll(a));
  if (accounts.length !== new Set(userIds).size) throw new ApiError(404, 'Eine der Firmen ist nicht mehr zugänglich. Bitte die Seite neu laden.');
  return accounts;
}

export interface FirmApprovals {
  account: string;
  periods: ReportedPeriod[];
  items: string[];
}

/**
 * The payroll files of several companies, one folder each, and the approvals behind them. Refused when a month in them
 * is not approved (any more).
 */
export async function firmFiles(db: DbClient, s: Session, userIds: string[], year: number, month: number, ip: string | null): Promise<{ entries: ZipEntry[]; approvals: FirmApprovals[] }> {
  const accounts = await payrollAccounts(db, s, userIds);
  const made = [];
  for (const a of accounts) {
    const f = await payrollFiles(db, sessionOf(a), year, month);
    if (!f.complete) throw new ApiError(409, `Bei ${a.org.name} ist inzwischen ein Monat nicht mehr freigegeben. Bitte die Seite neu laden.`);
    made.push({ a, f });
  }
  const entries: ZipEntry[] = [];
  const folders = new Set<string>();
  for (const { a, f } of made) {
    const plain = orgFileName(a.org);
    const folder = folders.has(plain.toLowerCase()) ? `${plain}_${a.org.slug}` : plain;
    folders.add(folder.toLowerCase());
    entries.push(...f.files.map((x) => ({ ...x, name: `${folder}/${x.name}` })));
    await audit(db, { id: a.user.id, email: a.user.email, ip }, a.org.id, 'export.xlsx', 'period', null, null, { year, month, users: f.people, bundle: true });
  }
  return { entries, approvals: made.flatMap(({ a, f }) => (f.approvals.length + f.items.length ? [{ account: a.user.id, periods: f.approvals, items: f.items }] : [])) };
}

/** Marks what was fetched as handed over, in each company with the rights and in the log of the own account there. */
export async function markFirms(db: DbClient, s: Session, ip: string | null, run: { year: number; month: number }, firms: FirmApprovals[]): Promise<{ count: number; skipped: number } & Partial<ReportedItems>> {
  const accounts = await payrollAccounts(db, s, firms.map((f) => f.account));
  const out = { count: 0, skipped: 0 };
  const told = { items: 0, gone: 0, again: 0 };
  for (const a of accounts) {
    const actor: AuditActor = { id: a.user.id, email: a.user.email, ip };
    const f = firms.find((x) => x.account === a.user.id)!;
    const r = await markExported(db, sessionOf(a), actor, run, f.periods, f.items);
    out.count += r.count;
    out.skipped += r.skipped;
    for (const k of ['items', 'gone', 'again'] as const) told[k] += r[k] ?? 0;
  }
  return { ...out, ...(firms.some((x) => x.items.length) && told) };
}

/** Months approved and pay items entered since a list of approvals was made; files fetched in the meantime may hold them. */
export async function approvedSince(db: DbClient, s: Session, year: number, month: number, known: ReportedPeriod[]): Promise<number> {
  const { approvals, items } = await firmMonth(db, { user: s.user, org: s.org, isNew: false }, year, month);
  const last = Math.max(...known.map((k) => Date.parse(k.approvedAt)));
  return approvals.filter((p) => Date.parse(p.approvedAt) > last && !known.some((k) => k.id === p.id)).length + items.length;
}
