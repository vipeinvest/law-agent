import { getDb } from '@/db/client';
import { handler, json } from '@/lib/api';
import { assertOperator } from '@/lib/cron-auth';
import { tellOfLate } from '@/lib/late';

export const dynamic = 'force-dynamic';

/** Called every five minutes by the cron sidecar (ops/late.sh) – Authorization: Bearer $CRON_SECRET. */
export const POST = handler(async (req) => {
  assertOperator(req, 'CRON_SECRET');
  return json(await tellOfLate(await getDb()));
});
