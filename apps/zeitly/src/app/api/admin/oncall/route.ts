import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { bookDuties, bookDutiesSchema, changeDuties, changeDutySchema, previewRota, rotaSchema, saveRota } from '@/lib/oncall';
import { assertCanManage } from '@/lib/team';

export const dynamic = 'force-dynamic';

const bodySchema = z.discriminatedUnion('action', [rotaSchema.extend({ action: z.literal('preview') }), rotaSchema.extend({ action: z.literal('save') }), changeDutySchema.extend({ action: z.literal('change') }), bookDutiesSchema.extend({ action: z.literal('book'), userId: z.string().uuid() })]);

/** Managers plan who of their people is on call, and enter it for those who do not use the app. */
export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, bodySchema);
  const db = await getDb();
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  if (b.action === 'preview') return json(await previewRota(db, s, b));
  if (b.action === 'save') return json(await saveRota(db, s, actor, b));
  if (b.action === 'book') return json(await bookDuties(db, s, actor, b.dates, await assertCanManage(db, s, b.userId)));
  return json(await changeDuties(db, s, actor, b));
});
