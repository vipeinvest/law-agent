import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp, hasRole } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { payrollMonth } from '@/lib/export/common';
import { fileStem, payrollExtras, programFile } from '@/lib/export/payroll-files';
import { payrollCorrections } from '@/lib/payroll-report';
import { buildCorrectionsCsv, buildPayrollCsv, buildPayrollXlsx, buildProjectsXlsx } from '@/lib/export/payroll-xlsx';
import { audit } from '@/lib/audit';
import { latePayItems } from '@/lib/pay-items';

export const dynamic = 'force-dynamic';

export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!hasRole(s.user, 'manager') && s.user.role !== 'payroll') return fail(403, 'Keine Berechtigung.');
  const url = new URL(req.url);
  const q = z.object({ year: z.coerce.number().int(), month: z.coerce.number().int().min(1).max(12), format: z.enum(['xlsx', 'csv', 'projects', 'corrections', 'program']).default('xlsx'), users: z.string().optional() }).safeParse(Object.fromEntries(url.searchParams));
  if (!q.success) return fail(400, 'year/month erforderlich.');
  const db = await getDb();
  const userIds = q.data.users ? q.data.users.split(',').filter(Boolean) : undefined;
  const data = await payrollMonth(db, s, q.data.year, q.data.month, userIds);
  const stem = fileStem(s.org, q.data.year, q.data.month);
  const program = q.data.format === 'program' ? programFile(s.org, data) : null;
  if (q.data.format === 'program' && !program) return fail(404, 'Für das Lohnprogramm ist noch keine Importdatei eingerichtet.');
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, `export.${q.data.format}`, 'period', null, null, { year: q.data.year, month: q.data.month, users: data.employees.length });
  const csv = (name: string, body: string) => new Response(body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}_${stem}.csv"`, 'cache-control': 'no-store' } });
  if (program) return new Response(Buffer.from(program.content), { headers: { 'content-type': 'text/csv', 'content-disposition': `attachment; filename="${program.name}"`, 'cache-control': 'no-store' } });
  if (q.data.format === 'corrections') return csv('Korrekturen', buildCorrectionsCsv((await payrollCorrections(db, s, userIds)).months, await latePayItems(db, s, q.data, userIds)));
  if (q.data.format === 'csv') return csv('Lohnarten', buildPayrollCsv(s.org, data));
  const buf = q.data.format === 'projects' ? await buildProjectsXlsx(s.org, data) : await buildPayrollXlsx(s.org, data, await payrollExtras(db, s, data, userIds));
  return new Response(Buffer.from(buf), {
    headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${q.data.format === 'projects' ? 'Projekte' : 'Lohnverrechnung'}_${stem}.xlsx"`, 'cache-control': 'no-store' },
  });
});
