import { z } from 'zod';
import { getDb } from '@/db/client';
import { monthRange } from '@/domain/time';
import { tripRules } from '@/domain/trips';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { fileSafe } from '@/lib/export/common';
import { buildTripsXlsx } from '@/lib/export/trips-xlsx';
import { seesPayItems } from '@/lib/pay-items';
import { listUsers } from '@/lib/repo';
import { listTrips } from '@/lib/trips';

export const dynamic = 'force-dynamic';

const query = z.object({ year: z.coerce.number().int().min(2020).max(2100), month: z.coerce.number().int().min(1).max(12).optional(), all: z.string().optional() });

/** The logbook of a month or a year: the own one, or with `all` that of everybody for admins and payroll. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const q = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Ungültiger Zeitraum.');
  const { year, month, all } = q.data;
  if (all && !seesPayItems(s.user)) return unauthorized();
  const db = await getDb();
  const { from, to } = month ? monthRange(year, month) : { from: `${year}-01-01`, to: `${year}-12-31` };
  const trips = await listTrips(db, s.org.id, from, to, all ? null : [s.user.id]);
  if (!trips.length) return fail(404, 'In diesem Zeitraum gibt es keine Fahrten.');
  const people = (all ? await listUsers(db, s.org.id, { includeInactive: true }) : [s.user]).filter((u) => trips.some((t) => t.userId === u.id));
  const file = await buildTripsXlsx(people.map((u) => ({ name: u.name, personnelNo: u.personnel_no, trips: trips.filter((t) => t.userId === u.id) })), tripRules(s.org.settings));
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.trips', 'org', s.org.id, null, { from, to, all: !!all, trips: trips.length });
  const name = `Fahrtenbuch_${fileSafe(all ? s.org.name : s.user.name)}_${from.slice(0, month ? 7 : 4)}.xlsx`;
  return new Response(Buffer.from(file), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
});
