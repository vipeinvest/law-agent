import { z } from 'zod';
import { getDb } from '@/db/client';
import { ApiError, handler, json, parseBody } from '@/lib/api';
import { joining, JOIN_GONE } from '@/lib/join';

export const dynamic = 'force-dynamic';

/** Whom the link is for, so that the page can say it. */
export const POST = handler(async (req) => {
  const { join } = await parseBody(req, z.object({ join: z.string().max(80) }));
  const found = await joining(await getDb(), join);
  if (!found) throw new ApiError(410, JOIN_GONE);
  return json({ name: found.name, firm: found.org_name });
});
