import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { rulesSchema, saveAllowances, takeSchema, takeSuggestions } from '@/lib/allowances';
import { addPayItems, copyPayItems, payItemSchema, removePayItem } from '@/lib/pay-items';

export const dynamic = 'force-dynamic';

const schema = z.union([z.object({ action: z.literal('copy'), year: payItemSchema.shape.year, month: payItemSchema.shape.month }), payItemSchema.extend({ action: z.literal('add') }), takeSchema.extend({ action: z.literal('take') })]);

/** Which allowances follow from the records. */
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, rulesSchema);
  return json({ rules: await saveAllowances(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b) });
});

export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  const db = await getDb();
  if (b.action === 'take') return json({ count: await takeSuggestions(db, s, actor, b) });
  return json(b.action === 'copy' ? await copyPayItems(db, s, actor, b.year, b.month) : { count: await addPayItems(db, s, actor, b) });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removePayItem(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
