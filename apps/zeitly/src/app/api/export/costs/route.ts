import { z } from 'zod';
import { getDb } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { addDays, toISODate } from '@/domain/time';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { laborCosts } from '@/lib/departments';
import { buildCostsCsv } from '@/lib/export/costs-csv';

export const dynamic = 'force-dynamic';

/** Labour costs of a span by department and person, for Excel. */
export const GET = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const q = z.object({ from: isoDate, to: isoDate }).safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success || q.data.to < q.data.from || q.data.to > addDays(q.data.from, 366)) return fail(400, 'Bitte einen Zeitraum bis zu einem Jahr angeben.');
  const { from, to } = q.data;
  const db = await getDb();
  const report = await laborCosts(db, s.org, from, to, toISODate(new Date(), s.org.time_zone));
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.costs', 'org', s.org.id, null, { from, to });
  return new Response(buildCostsCsv(report), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="Personalkosten_${from}_${to}.csv"`, 'cache-control': 'no-store' } });
});
