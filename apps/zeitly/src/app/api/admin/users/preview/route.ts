import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession } from '@/lib/auth';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { employmentSchema } from '@/lib/employment-schema';
import type { UserRow } from '@/lib/org';
import { fmtMonth } from '@/lib/format';
import { evaluateUserMonth, unapprovedBefore } from '@/lib/period';
import { getUser } from '@/lib/repo';
import { toISODate } from '@/domain/time';
import { balanceToDate } from '@/domain/workday';
import { moveAccount } from '@/domain/stays';

export const dynamic = 'force-dynamic';

/** Time account of a person as of yesterday, now and with other contract data. `waiting`: months that
 * would newly belong to the account but count only after their approval. Changes nothing. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, z.object({ id: z.string().uuid(), employment: employmentSchema }));
  const db = await getDb();
  const user = await getUser(db, s.org.id, b.id);
  if (!user) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  const today = toISODate(new Date(), s.org.time_zone);
  const balance = async (u: UserRow) => {
    const { summary } = await evaluateUserMonth(db, s.org, u, Number(today.slice(0, 4)), Number(today.slice(5, 7)));
    return balanceToDate(summary, today);
  };
  moveAccount(user.employment, b.employment);
  const changed = { ...user, employment: { ...b.employment, earlier: b.employment.earlier ?? user.employment?.earlier, stays: user.employment?.stays } as UserRow['employment'] };
  const waiting = async (u: UserRow) => (await unapprovedBefore(db, s.org, u, Number(today.slice(0, 4)), Number(today.slice(5, 7)))).map(([y, m]) => fmtMonth(y, m));
  const known = await waiting(user);
  return json({ before: await balance(user), after: await balance(changed), waiting: (await waiting(changed)).filter((m) => !known.includes(m)) });
});
