import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { importProjects } from '@/lib/project-import';

export const dynamic = 'force-dynamic';

/** Objects or projects from a pasted list: shown first (dryRun), then created. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, z.object({ text: z.string().min(1).max(200_000), dryRun: z.boolean().default(true) }));
  return json(await importProjects(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b.text, b.dryRun));
});
