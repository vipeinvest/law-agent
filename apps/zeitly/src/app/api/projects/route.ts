import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { addProject, mayAddProject, newProjectSchema, NOT_ALLOWED } from '@/lib/staff-projects';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, newProjectSchema);
  if (!mayAddProject(s.org, s.user)) throw new ApiError(403, NOT_ALLOWED);
  const r = await addProject(await getDb(), s.org, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  return json(r, { status: r.known ? 200 : 201 });
});
