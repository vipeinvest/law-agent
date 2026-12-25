import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { listDepartments } from '@/lib/departments';
import { fileSafe } from '@/lib/export/common';
import { buildYouthPdf } from '@/lib/export/youth-pdf';
import { toISODate } from '@/domain/time';
import { youthRegister } from '@/lib/youth-register';

export const dynamic = 'force-dynamic';

/** The list of young people as a PDF (§ 26 KJBG), for the company or one department: every branch has to have it at hand. */
export const GET = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const db = await getDb();
  const asked = new URL(req.url).searchParams.get('abt');
  const department = asked ? (await listDepartments(db, s.org.id)).find((d) => d.id === asked) : null;
  if (asked && !department) return fail(404, 'Abteilung nicht gefunden.');
  const entries = (await youthRegister(db, s.org, department?.id)).filter((e) => !e.upcoming);
  if (!entries.length) return fail(404, 'Im Verzeichnis steht niemand.');
  const pdf = await buildYouthPdf(s.org, entries, department?.name ?? null, s.user.name);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.youth', 'youth', null, null, { users: entries.map((e) => e.id) });
  const name = `Verzeichnis_Jugendliche_${fileSafe(department?.name ?? s.org.name)}_${toISODate(new Date(), s.org.time_zone)}.pdf`;
  return new Response(Buffer.from(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
});
