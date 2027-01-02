import { getDb } from '@/db/client';
import { handler, json } from '@/lib/api';
import { assertOperator } from '@/lib/cron-auth';
import { runHousekeeping } from '@/lib/maintenance';

export const dynamic = 'force-dynamic';

/** Called daily by the cron sidecar (docker-compose) – Authorization: Bearer $CRON_SECRET. */
export const POST = handler(async (req) => {
  assertOperator(req, 'CRON_SECRET');
  const db = await getDb();
  const result = await runHousekeeping(db);
  console.info('[housekeeping]', JSON.stringify(result));
  return json(result);
});
