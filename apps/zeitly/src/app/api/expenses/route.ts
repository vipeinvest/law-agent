import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { expenseForm, removeExpense, saveExpense } from '@/lib/expenses';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Own expenses: a new one, or with `id` a changed one; the receipt comes along as a file. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { input, content } = await expenseForm(req);
  return json({ expense: await saveExpense(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, input, content) });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeExpense(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
