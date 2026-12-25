import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, handler, json, unauthorized } from '@/lib/api';
import { canDistribute, deleteDocuments, distributeDocuments, distributeSchema, documentSchema, mailDocuments, withUpload } from '@/lib/documents';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Hands documents out: the files again, with the pages for each person as confirmed on the page. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s || !canDistribute(s.user)) return unauthorized();
  const db = await getDb();
  const r = await withUpload(db, s, req, async (data, files) => {
    const [d, b] = [documentSchema.safeParse(data), distributeSchema.safeParse(data)];
    if (!d.success || !b.success) throw new ApiError(400, b.error?.issues[0]?.message ?? 'Bitte Zeitraum oder Bezeichnung angeben.');
    const done = await distributeDocuments(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await files(), d.data, b.data);
    if (b.data.mail) mailDocuments(db, s).catch((e) => console.warn('[documents] mails stopped', e instanceof Error ? e.message : e));
    return done;
  });
  return json(r, { status: 201 });
});

const deleteSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(1000) });
/** Takes back several at once, such as payslips given for the wrong month. */
export const DELETE = handler(async (req) => {
  const s = await apiSession();
  if (!s || !canDistribute(s.user)) return unauthorized();
  const { ids } = deleteSchema.parse(await req.json());
  return json({ count: await deleteDocuments(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, ids) });
});
