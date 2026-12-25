import { getDb } from '@/db/client';
import { handler, json } from '@/lib/api';
import { assertOperator } from '@/lib/cron-auth';
import { remindAll } from '@/lib/reminders';

export const dynamic = 'force-dynamic';

/** Called every morning by the cron sidecar (docker-compose) – Authorization: Bearer $CRON_SECRET. */
export const POST = handler(async (req) => {
  assertOperator(req, 'CRON_SECRET');
  const result = await remindAll(await getDb());
  console.info('[reminders]', JSON.stringify(result));
  return json(result);
});
