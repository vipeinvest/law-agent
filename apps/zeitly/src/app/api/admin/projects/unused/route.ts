import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { closeUnused, unusedProjects, unusedSchema } from '@/lib/staff-projects';

export const dynamic = 'force-dynamic';

/** Shows (dryRun) or closes the projects nobody books on any more. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, unusedSchema);
  const db = await getDb();
  if (b.dryRun || !b.ids) return json({ projects: await unusedProjects(db, s.org.id, b.days) });
  return json({ closed: await closeUnused(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b.days, b.ids) });
});
