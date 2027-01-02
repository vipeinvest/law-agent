import { z } from 'zod';
import { getDb } from '@/db/client';
import { fail, handler, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { audit } from '@/lib/audit';
import { badWeatherList } from '@/lib/bad-weather';
import { buildBadWeatherXlsx } from '@/lib/export/bad-weather-xlsx';
import { fileSafe } from '@/lib/export/common';
import { seesPayItems } from '@/lib/pay-items';

export const dynamic = 'force-dynamic';

const query = z.object({ m: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/) });

/** Hours lost to the weather in a month, for the application to the BUAK: for admins and payroll. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s || !seesPayItems(s.user)) return unauthorized();
  const q = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Ungültiger Zeitraum.');
  const db = await getDb();
  const list = await badWeatherList(db, s, Number(q.data.m.slice(0, 4)), Number(q.data.m.slice(5)));
  if (!list.length) return fail(404, 'In diesem Monat ist kein Schlechtwetter eingetragen.');
  const file = await buildBadWeatherXlsx(list);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.weather', 'org', s.org.id, null, { month: q.data.m, people: list.length });
  return new Response(Buffer.from(file), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="Schlechtwetter_${fileSafe(s.org.name)}_${q.data.m}.xlsx"`, 'cache-control': 'private, no-store' } });
});
