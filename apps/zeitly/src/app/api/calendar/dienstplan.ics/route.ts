import { getDb } from '@/db/client';
import { fail, handler } from '@/lib/api';
import { calendarOf } from '@/lib/calendar-link';

export const dynamic = 'force-dynamic';

/** Asked for by calendar apps, without a login. The key stands in the query, so that it never gets into our own error log. */
export const GET = handler(async (req) => {
  const key = new URL(req.url).searchParams.get('k') ?? '';
  const file = /^[\w-]{43}$/.test(key) ? await calendarOf(await getDb(), key) : null;
  if (!file) return fail(404, 'Diesen Kalender gibt es nicht mehr.');
  return new Response(file, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="dienstplan.ics"', 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' } });
});
