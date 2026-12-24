import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession } from '@/lib/auth';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { employmentSchema } from '@/lib/employment-schema';
import type { UserRow } from '@/lib/org';
import { evaluateUserMonth } from '@/lib/period';
import { getUser } from '@/lib/repo';
import { toISODate } from '@/domain/time';
import { balanceOf } from '@/domain/workday';

export const dynamic = 'force-dynamic';

/** Time account of a person as of yesterday, now and with other contract data. Changes nothing. */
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
    return summary.balanceStartMinutes + summary.days.filter((d) => d.date < today).reduce((sum, d) => sum + balanceOf(d), 0);
  };
  return json({ before: await balance(user), after: await balance({ ...user, employment: b.employment as UserRow['employment'] }) });
});
