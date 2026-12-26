import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { qualificationSchema, removeQualification, saveQualification } from '@/lib/qualifications';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, qualificationSchema);
  const qualification = await saveQualification(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  return json({ qualification }, { status: b.id ? 200 : 201 });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  await removeQualification(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  return json({ ok: true });
});
