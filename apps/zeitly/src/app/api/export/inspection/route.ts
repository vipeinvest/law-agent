import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp, hasRole } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { fileSafe } from '@/lib/export/common';
import { buildInspectionPdf } from '@/lib/export/inspection-pdf';
import { loadInspection } from '@/lib/inspection';

export const dynamic = 'force-dynamic';

const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
const query = z.object({ from: month, to: month, userId: z.array(z.string().uuid()).max(600) });

/** The records of several months and people in one PDF, for an inspection by the Arbeitsinspektorat. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!hasRole(s.user, 'manager') && s.user.role !== 'payroll') return fail(403, 'Keine Berechtigung.');
  const params = new URL(req.url).searchParams;
  const q = query.safeParse({ from: params.get('from'), to: params.get('to'), userId: params.getAll('userId') });
  if (!q.success) return fail(400, 'Bitte den ersten und den letzten Monat angeben.');
  const db = await getDb();
  const inspection = await loadInspection(db, s, q.data, q.data.userId);
  if (!inspection.people.length && !inspection.before.length) return fail(404, 'In diesem Zeitraum gibt es keine Aufzeichnungen.');
  const pdf = await buildInspectionPdf(s.org, inspection, s.user.name);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.inspection', 'period', null, null, { from: inspection.from, to: inspection.to, users: [...new Set([...inspection.people.map((p) => p.user.id), ...inspection.before.map((b) => b.userId)])] });
  const name = `Pruefmappe_${fileSafe(s.org.name)}_${inspection.from}_bis_${inspection.to}.pdf`;
  return new Response(Buffer.from(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
});
