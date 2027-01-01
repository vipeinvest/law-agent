import { z } from 'zod';
import { getDb } from '@/db/client';
import { toISODate } from '@/domain/time';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { buildSlipsPdf } from '@/lib/export/work-slips-pdf';
import { signedSlips } from '@/lib/work-slips';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;
/** More than anybody puts behind one invoice. */
const MOST = 300;

/** Several slips in one file, to go with an invoice: `offen=1` those not billed yet, `projekt` those of one project. */
export const GET = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const q = new URL(req.url).searchParams;
  const project = z.string().uuid().safeParse(q.get('projekt'));
  if (q.get('projekt') && !project.success) return fail(404, 'Projekt nicht gefunden.');
  const db = await getDb();
  const slips = await signedSlips(db, s.org.id, { open: q.get('offen') === '1' ? true : undefined, projectId: project.data }, MOST + 1);
  if (!slips.length) return fail(404, 'Hier gibt es keine Arbeitsscheine.');
  if (slips.length > MOST) return fail(400, `Das sind mehr als ${MOST} Arbeitsscheine. Bitte wähle ein Projekt.`);
  const file = await buildSlipsPdf(s.org, slips);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.slips', 'org', s.org.id, null, { count: slips.length });
  return new Response(Buffer.from(file), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="Arbeitsscheine_${toISODate(new Date(), s.org.time_zone)}.pdf"`, 'cache-control': 'no-store' } });
});
