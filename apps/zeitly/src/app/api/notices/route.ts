import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { mailNotice, noticeSchema, sendNotice, withdrawNotice } from '@/lib/notices';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, noticeSchema);
  const db = await getDb();
  const sent = await sendNotice(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  // many mails take longer than a browser waits; a second try goes on with those that are missing
  if (b.mail) mailNotice(db, s, b.id).catch((e) => console.warn('[notices] mails stopped', e instanceof Error ? e.message : e));
  return json(sent, { status: 201 });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('manager', { afterTrial: 'open' });
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await withdrawNotice(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
