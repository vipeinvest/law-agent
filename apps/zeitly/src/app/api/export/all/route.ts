import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { exportBusy, exportDownload, exportSize } from '@/lib/full-export';

export const dynamic = 'force-dynamic';

/** Everything the company has stored here, for the owner; `?info=1` only says how much it is. Also after the trial. */
export const GET = handler(async (req) => {
  const s = await apiSession('owner');
  if (!s) return unauthorized();
  const db = await getDb();
  const busy = exportBusy(s.org.id);
  if (new URL(req.url).searchParams.get('info') === '1') return json({ ...(await exportSize(db, s.org.id)), busy });
  if (busy) return fail(429, 'Es läuft schon ein Download. Bitte abwarten, bis er fertig ist.');
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.all', 'org', s.org.id, null, null);
  return exportDownload(db, { org: s.org, person: null });
});
