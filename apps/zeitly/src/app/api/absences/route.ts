import { z } from 'zod';
import { getDb } from '@/db/client';
import { absenceSchema, assertNoTimes } from '@/lib/absences';
import { enterAbsence, enterSeries } from '@/lib/absence-entry';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { listAbsences } from '@/lib/repo';
import { assertCanManage } from '@/lib/team';

export const dynamic = 'force-dynamic';

export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const url = new URL(req.url);
  const q = z.object({ from: z.string(), to: z.string(), userId: z.string().uuid().optional() }).safeParse(Object.fromEntries(url.searchParams));
  if (!q.success) return fail(400, 'from/to erforderlich.');
  const db = await getDb();
  return json({ absences: await listAbsences(db, s.org.id, (await assertCanManage(db, s, q.data.userId)).id, q.data.from, q.data.to) });
});

const schema = absenceSchema.extend({ userId: z.string().uuid().optional(), /** The person has seen that times are recorded on these days. */ timesSeen: z.boolean().optional(), /** Every week on these days only, 1 is Monday. */ weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional() });

export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const person = await assertCanManage(db, s, b.userId);
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  if (b.weekdays) return json(await enterSeries(db, s, actor, person, b, b.weekdays), { status: 201 });
  return json(await enterAbsence(db, s, actor, person, b, b.timesSeen ? undefined : (c) => assertNoTimes(c, s.org.id, person.id, b)), { status: 201 });
});
