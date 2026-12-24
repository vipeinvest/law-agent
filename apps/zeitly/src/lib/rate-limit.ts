import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';

export interface Limit {
  max: number;
  windowMinutes: number;
}

/** Counts one event atomically (safe across replicas and parallel requests). Returns the wait in seconds when over the limit, else 0. */
export async function countEvent(db: DbClient, key: string, limit: Limit): Promise<number> {
  const { rows } = await db.query<{ count: number; wait: number }>(
    `insert into zt_rate_limits as r (key, count, resets_at) values ($1, 1, now() + ($2 || ' minutes')::interval)
     on conflict (key) do update set
       count = case when r.resets_at <= now() then 1 else least(r.count + 1, 1000000) end,
       resets_at = case when r.resets_at <= now() then excluded.resets_at else r.resets_at end
     returning count, greatest(1, ceil(extract(epoch from resets_at - now())))::int as wait`,
    [key, String(limit.windowMinutes)],
  );
  return rows[0].count > limit.max ? rows[0].wait : 0;
}

/** Would the next event be over the limit? Counts nothing. */
export async function limitReached(db: DbClient, key: string, limit: Limit): Promise<boolean> {
  const { rows } = await db.query(`select 1 from zt_rate_limits where key = $1 and count >= $2 and resets_at > now()`, [key, limit.max]);
  return rows.length > 0;
}

/** Takes one counted event back (it turned out to be legitimate). */
export async function uncountEvent(db: DbClient, keys: string[]): Promise<void> {
  await db.query(`update zt_rate_limits set count = greatest(count - 1, 0) where key = any($1::text[])`, [keys]);
}

export async function clearEvents(db: DbClient, keys: string[]): Promise<void> {
  await db.query(`delete from zt_rate_limits where key = any($1::text[])`, [keys]);
}

export function waitText(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 90) return `in ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'}`;
  return `in etwa ${Math.ceil(minutes / 60)} Stunden`;
}

export function tooMany(what: string, waitSeconds: number): ApiError {
  return new ApiError(429, `${what} Bitte ${waitText(waitSeconds)} erneut versuchen.`, { retryAfterSeconds: waitSeconds });
}
