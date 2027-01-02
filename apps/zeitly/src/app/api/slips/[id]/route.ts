import { z } from 'zod';
import { getDb } from '@/db/client';
import { tk } from '@/i18n/core';
import { apiSession } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { buildSlipsPdf } from '@/lib/export/work-slips-pdf';
import { slipFor } from '@/lib/work-slips';

export const dynamic = 'force-dynamic';

/** The slip on paper, for whoever wrote it and for admins. */
export const GET = handler(async (_req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!z.string().uuid().safeParse(params.id).success) return fail(404, tk('Diesen Arbeitsschein gibt es nicht mehr.'));
  const slip = await slipFor(await getDb(), s, params.id);
  return new Response(Buffer.from(await buildSlipsPdf(s.org, [slip])), { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="Arbeitsschein_${slip.no}_${slip.date}.pdf"`, 'cache-control': 'private, no-store' } });
});
