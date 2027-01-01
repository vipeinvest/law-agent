import { getDb } from '@/db/client';
import { toISODate } from '@/domain/time';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { fileSafe } from '@/lib/export/common';
import { buildProjectPdf, buildProjectReportXlsx } from '@/lib/export/project-report';
import { projectReport, projectsFor, readReport } from '@/lib/project-report';

export const dynamic = 'force-dynamic';

/** The hours of one project for its customer, as PDF or workbook, with what was chosen on the page. */
export const GET = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const q = Object.fromEntries(new URL(req.url).searchParams);
  const db = await getDb();
  const { projects, only } = await projectsFor(db, s);
  const project = projects.find((p) => p.id === q.id);
  if (!project) return fail(404, 'Projekt nicht gefunden.');
  const { from, to, view } = readReport(q, toISODate(new Date(), s.org.time_zone));
  const report = await projectReport(db, s.org, project.id, from, to, view.travel, only);
  if (!report.lines.length) return fail(404, 'In diesem Zeitraum gibt es keine Stunden auf dem Projekt.');
  const xlsx = q.format === 'xlsx';
  const file = await (xlsx ? buildProjectReportXlsx : buildProjectPdf)(s.org, project, report, { from, to, view });
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.project', 'project', project.id, null, { from, to, ...view, format: xlsx ? 'xlsx' : 'pdf', lines: report.lines.length });
  const name = `Stundennachweis_${fileSafe(project.code)}_${from}_${to}.${xlsx ? 'xlsx' : 'pdf'}`;
  return new Response(Buffer.from(file), { headers: { 'content-type': xlsx ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
});
