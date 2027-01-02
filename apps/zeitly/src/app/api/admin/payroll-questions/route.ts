import { z } from 'zod';
import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp, type Session } from '@/lib/auth';
import { seesPayItems } from '@/lib/pay-items';
import { answerQuestion, answerSchema, askQuestion, askSchema, withdrawQuestion } from '@/lib/payroll-questions';

export const dynamic = 'force-dynamic';

const actorOf = (s: Session) => ({ id: s.user.id, email: s.user.email, ip: clientIp() });

/** Payroll asks about a month. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s || !seesPayItems(s.user)) return unauthorized();
  await askQuestion(await getDb(), s, actorOf(s), await parseBody(req, askSchema));
  return json({ ok: true });
});

/** An admin answers. */
export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, answerSchema);
  await answerQuestion(await getDb(), s, actorOf(s), b.id, b.answer);
  return json({ ok: true });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession();
  if (!s || !seesPayItems(s.user)) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await withdrawQuestion(await getDb(), s, actorOf(s), id);
  return json({ ok: true });
});
