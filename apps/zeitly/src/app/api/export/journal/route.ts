import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp, hasRole } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { evaluateUserMonth, type EvaluatedPeriod } from '@/lib/period';
import { getUser } from '@/lib/repo';
import { buildJournalPdf } from '@/lib/export/journal-pdf';
import { evaluateOrgMonth, fileSafe } from '@/lib/export/common';
import { audit } from '@/lib/audit';

export const dynamic = 'force-dynamic';

export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const url = new URL(req.url);
  const q = z.object({ year: z.coerce.number().int(), month: z.coerce.number().int().min(1).max(12), userId: z.string().uuid().optional(), all: z.string().optional() }).safeParse(Object.fromEntries(url.searchParams));
  if (!q.success) return fail(400, 'year/month erforderlich.');
  const db = await getDb();
  const inputs: EvaluatedPeriod[] = [];
  if (q.data.all === '1') {
    if (!hasRole(s.user, 'manager') && s.user.role !== 'payroll') return fail(403, 'Keine Berechtigung.');
    inputs.push(...(await evaluateOrgMonth(db, s, q.data.year, q.data.month)).employees);
  } else {
    const userId = q.data.userId && q.data.userId !== s.user.id ? q.data.userId : s.user.id;
    if (userId !== s.user.id && !hasRole(s.user, 'manager') && s.user.role !== 'payroll') return fail(403, 'Keine Berechtigung.');
    const user = userId === s.user.id ? s.user : await getUser(db, s.org.id, userId);
    if (!user) return fail(404, 'Mitarbeiter nicht gefunden.');
    inputs.push(await evaluateUserMonth(db, s.org, user, q.data.year, q.data.month));
  }
  if (inputs.length === 0) return fail(404, 'Keine Mitarbeiter.');
  const pdf = await buildJournalPdf(inputs);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.journal', 'period', null, null, { year: q.data.year, month: q.data.month, users: inputs.map((i) => i.user.id) });
  const name = inputs.length === 1 ? `Arbeitszeitnachweis_${fileSafe(inputs[0].user.name)}_${q.data.year}-${String(q.data.month).padStart(2, '0')}.pdf` : `Arbeitszeitnachweise_${fileSafe(s.org.name)}_${q.data.year}-${String(q.data.month).padStart(2, '0')}.pdf`;
  return new Response(Buffer.from(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': `${url.searchParams.get('inline') ? 'inline' : 'attachment'}; filename="${name}"`, 'cache-control': 'no-store' } });
});
