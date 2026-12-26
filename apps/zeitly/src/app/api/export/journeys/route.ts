import { z } from 'zod';
import { getDb } from '@/db/client';
import { journeyRules } from '@/domain/journeys';
import { monthRange } from '@/domain/time';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { apiSession, clientIp } from '@/lib/auth';
import { fileSafe } from '@/lib/export/common';
import { buildJourneysXlsx } from '@/lib/export/journeys-xlsx';
import { listJourneys } from '@/lib/journeys';
import { seesPayItems } from '@/lib/pay-items';
import { listUsers } from '@/lib/repo';

export const dynamic = 'force-dynamic';

const query = z.object({ year: z.coerce.number().int().min(2020).max(2100), month: z.coerce.number().int().min(1).max(12).optional(), all: z.string().optional() });

/** The journeys of a month or a year: the own ones, or with `all` those of everybody for admins and payroll. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const q = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Ungültiger Zeitraum.');
  const { year, month, all } = q.data;
  if (all && !seesPayItems(s.user)) return unauthorized();
  const db = await getDb();
  const { from, to } = month ? monthRange(year, month) : { from: `${year}-01-01`, to: `${year}-12-31` };
  const journeys = await listJourneys(db, s.org.id, from, to, all ? null : [s.user.id]);
  if (!journeys.length) return fail(404, 'In diesem Zeitraum gibt es keine Dienstreisen.');
  const people = (all ? await listUsers(db, s.org.id, { includeInactive: true }) : [s.user]).filter((u) => journeys.some((t) => t.userId === u.id));
  const file = await buildJourneysXlsx(people.map((u) => ({ name: u.name, personnelNo: u.personnel_no, journeys: journeys.filter((t) => t.userId === u.id) })), journeyRules(s.org.settings), s.org.time_zone);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.journeys', 'org', s.org.id, null, { from, to, all: !!all, journeys: journeys.length });
  const name = `Dienstreisen_${fileSafe(all ? s.org.name : s.user.name)}_${from.slice(0, month ? 7 : 4)}.xlsx`;
  return new Response(Buffer.from(file), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
});
