import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { payExpenses, payExpensesSchema, refuseExpense, refuseExpenseSchema, reopenExpense, reopenExpenseSchema, saveExpenseRules, saveExpenseRulesSchema } from '@/lib/expenses';

export const dynamic = 'force-dynamic';

const schema = z.union([payExpensesSchema.extend({ action: z.literal('pay') }), refuseExpenseSchema.extend({ action: z.literal('refuse') }), reopenExpenseSchema.extend({ action: z.literal('reopen') })]);

/** Expenses go to payroll, are marked as given back, or go back to whoever entered them. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  const db = await getDb();
  if (b.action === 'pay') return json(await payExpenses(db, s, actor, b));
  if (b.action === 'refuse') return json(await refuseExpense(db, s, actor, b));
  await reopenExpense(db, s, actor, b.id);
  return json({ ok: true });
});

/** Whether expenses are entered here, and their wage type. */
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  await saveExpenseRules(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, saveExpenseRulesSchema));
  return json({ ok: true });
});
