import 'server-only';
import type { DbClient } from '@/db/client';
import type { Session } from './auth';

/** The same thing was sent once more, because the answer to the first time got lost. */
export class Repeated extends Error {}

/** Takes the id that a device gave to what it sends. In the same transaction as the change: a refused one frees the id again, a parallel repeat waits for the first one. */
export async function claimOnce(c: DbClient, s: Session, clientId: string): Promise<void> {
  const { rows } = await c.query(`insert into zt_client_actions (user_id, client_id, org_id) values ($1,$2,$3) on conflict do nothing returning client_id`, [s.user.id, clientId, s.org.id]);
  if (!rows.length) throw new Repeated();
}
