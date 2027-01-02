import { z } from 'zod';
import { getDb } from '@/db/client';
import { absenceSchema, checkAbsence } from '@/lib/absences';
import { previewAbsence } from '@/lib/absence-entry';
import { apiSession, hasRole } from '@/lib/auth';
import { fail, handler, json, unauthorized } from '@/lib/api';
import { assertCanManage } from '@/lib/team';

export const dynamic = 'force-dynamic';

const schema = absenceSchema.pick({ type: true }).extend({ from: absenceSchema.shape.dateFrom, to: absenceSchema.shape.dateTo, half: z.literal('1').optional(), userId: z.string().uuid().optional() });

/** What an absence would cost, before it is asked for. Stores nothing. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const q = schema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'from/to erforderlich.');
  const b = { type: q.data.type, dateFrom: q.data.from, dateTo: q.data.to, halfDay: !!q.data.half };
  checkAbsence(b);
  const db = await getDb();
  return json(await previewAbsence(db, s.org, await assertCanManage(db, s, q.data.userId), b, hasRole(s.user, 'manager')));
});
