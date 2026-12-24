import 'server-only';
import type { Db, DbClient } from '@/db/client';
import { ApiError } from './api';
import { hasRole, type Session } from './auth';
import { fmtMonth } from './format';
import { isLockedStatus, listPeriodsBetween, type PeriodRow } from './repo';

/** Runs fn in a transaction; joins the caller's transaction when there already is one. */
export async function inTx<T>(db: DbClient, fn: (c: DbClient) => Promise<T>): Promise<T> {
  const tx = (db as Partial<Db>).tx;
  return typeof tx === 'function' ? tx.call(db, fn) as Promise<T> : fn(db);
}

/** Serialises everything that changes or closes months of these people until the transaction ends. */
export async function lockUsers(c: DbClient, userIds: string[]): Promise<void> {
  for (const id of Array.from(new Set(userIds)).sort()) await c.query(`select pg_advisory_xact_lock(hashtextextended($1, 7317))`, [id]);
}

/**
 * Runs fn in a transaction while nobody else changes or closes months of this person. State the change depends on
 * (running clock, booking, shift) has to be read inside, otherwise two calls at the same time both act on it.
 */
export async function withUserLock<T>(db: DbClient, userId: string, fn: (c: DbClient) => Promise<T>): Promise<T> {
  return inTx(db, async (c) => {
    await lockUsers(c, [userId]);
    return fn(c);
  });
}

/** Months of the person between two days that this session may not change. */
export async function lockedMonths(db: DbClient, s: Session, userId: string, from: string, to: string): Promise<PeriodRow[]> {
  const rows = await listPeriodsBetween(db, s.org.id, userId, from, to);
  // managers may correct submitted months before approval
  return rows.filter((p) => isLockedStatus(p.status) && !(p.status === 'submitted' && hasRole(s.user, 'manager')));
}

/** The one lock check for every path that changes a month: refuses when any month between the two days is closed. */
export async function assertRangeEditable(db: DbClient, s: Session, userId: string, from: string, to: string): Promise<void> {
  const locked = await lockedMonths(db, s, userId, from, to);
  if (locked.length) throw lockedError(s, locked);
}

export function lockedError(s: Session, locked: PeriodRow[]): ApiError {
  const months = locked.map((p) => ({ year: p.year, month: p.month, status: p.status }));
  if (locked.every((p) => p.status === 'submitted')) {
    return new ApiError(409, `${monthList(locked)} ${locked.length > 1 ? 'wurden' : 'wurde'} bereits eingereicht. Bitte wende dich für Änderungen an deine Führungskraft.`, { months });
  }
  const hint = hasRole(s.user, 'admin')
    ? 'Zum Ändern den Monat bitte zuerst unter Freigaben wieder öffnen.'
    : hasRole(s.user, 'manager')
      ? 'Zum Ändern muss ein Admin den Monat wieder öffnen.'
      : 'Bitte melde die Änderung (z. B. einen Krankenstand) deiner Führungskraft – ein Admin kann den Monat wieder öffnen.';
  const closed = locked.filter((p) => p.status !== 'submitted');
  return new ApiError(409, `${monthList(closed)} ${closed.length > 1 ? 'sind' : 'ist'} freigegeben und gesperrt. ${hint}`, { months });
}

function monthList(rows: PeriodRow[]): string {
  return rows.map((p) => fmtMonth(p.year, p.month)).join(', ');
}

export interface EditRange {
  userId: string;
  from: string;
  to: string;
}

/** Checks the month lock and applies the change in one transaction, so an approval cannot slip in between. */
export async function editRanges<T>(db: DbClient, s: Session, ranges: EditRange[], fn: (c: DbClient) => Promise<T>): Promise<T> {
  return inTx(db, async (c) => {
    await lockUsers(c, ranges.map((r) => r.userId));
    for (const r of ranges) await assertRangeEditable(c, s, r.userId, r.from, r.to);
    return fn(c);
  });
}
