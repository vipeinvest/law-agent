import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { exportDownload } from '@/lib/full-export';
import { getUser } from '@/lib/repo';

export const dynamic = 'force-dynamic';

/** What is stored about one person (Art. 15 DSGVO), to hand over to people who have no access or none any more. */
export const GET = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const id = z.string().uuid().safeParse(new URL(req.url).searchParams.get('userId'));
  if (!id.success) return fail(400, 'Person erforderlich.');
  const db = await getDb();
  const person = await getUser(db, s.org.id, id.data);
  if (!person) return fail(404, 'Person nicht gefunden.');
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.person', 'user', person.id, null, null);
  return exportDownload(db, { org: s.org, person });
});
