import { getDb } from '@/db/client';
import { handler, json } from '@/lib/api';
import { assertOperator } from '@/lib/cron-auth';
import { mailExpiring } from '@/lib/qualification-mails';
import { remindAll } from '@/lib/reminders';

export const dynamic = 'force-dynamic';

/** Called every morning by the cron sidecar (docker-compose) – Authorization: Bearer $CRON_SECRET. */
export const POST = handler(async (req) => {
  assertOperator(req, 'CRON_SECRET');
  const db = await getDb();
  // first, as it takes a moment; the other can take an hour
  const qualifications = await mailExpiring(db);
  const result = { ...(await remindAll(db)), qualifications };
  console.info('[reminders]', JSON.stringify(result));
  return json(result);
});
