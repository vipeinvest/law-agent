import { z } from 'zod';
import { getDb } from '@/db/client';
import { fail, handler, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { buildZip } from '@/lib/export/zip';
import { firmFiles, MAX_FIRMS } from '@/lib/firms';

export const dynamic = 'force-dynamic';

const query = z.object({ year: z.coerce.number().int().min(2020).max(2100), month: z.coerce.number().int().min(1).max(12), accounts: z.string().transform((v) => v.split(',')).pipe(z.array(z.string().uuid()).min(1).max(MAX_FIRMS)) });

/**
 * One ZIP with the payroll files of several companies of the same person, and the approvals it was made from: only these
 * may be marked as handed over afterwards, whatever is approved in the meantime.
 */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const q = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Monat und Firmen erforderlich.');
  const { year, month, accounts } = q.data;
  const { entries, approvals } = await firmFiles(await getDb(), s, accounts, year, month, clientIp());
  const body = new FormData();
  body.set('approvals', JSON.stringify(approvals));
  body.set('file', new Blob([buildZip(entries)], { type: 'application/zip' }), `Lohnverrechnung_${year}-${String(month).padStart(2, '0')}.zip`);
  return new Response(body, { headers: { 'cache-control': 'no-store' } });
});
