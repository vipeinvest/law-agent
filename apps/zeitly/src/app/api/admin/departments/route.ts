import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { departmentSchema, removeDepartment, saveDepartment } from '@/lib/departments';
import { settleSwaps } from '@/lib/swap-end';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, departmentSchema);
  const db = await getDb();
  const department = await saveDepartment(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  await settleSwaps(db, s.org);
  return json({ department }, { status: b.id ? 200 : 201 });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const { id } = await parseBody(req, z.object({ id: z.string().uuid() }));
  const db = await getDb();
  await removeDepartment(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id);
  await settleSwaps(db, s.org);
  return json({ ok: true });
});
