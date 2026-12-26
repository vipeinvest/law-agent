import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { readReceipt } from '@/lib/expenses';

export const dynamic = 'force-dynamic';

/** The receipt of an expense, for the person it belongs to, admins and payroll. */
export const GET = handler(async (_req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!z.string().uuid().safeParse(params.id).success) return fail(404, 'Diesen Beleg gibt es nicht mehr.');
  const r = await readReceipt(await getDb(), s, params.id);
  return new Response(new Uint8Array(r.content), { headers: { 'content-type': r.mime, 'content-disposition': `inline; filename="${r.name}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
});
