import { getDb } from '@/db/client';
import { apiSession } from '@/lib/auth';
import { ApiError, handler, json, unauthorized } from '@/lib/api';
import { canDistribute, documentSchema, proposeDocuments, withUpload } from '@/lib/documents';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Reads payslips and proposes whose pages they are. Nothing is kept. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s || !canDistribute(s.user)) return unauthorized();
  const db = await getDb();
  return json(
    await withUpload(db, s, req, async (data, files) => {
      const d = documentSchema.safeParse(data);
      if (!d.success) throw new ApiError(400, 'Bitte Zeitraum oder Bezeichnung angeben.');
      return proposeDocuments(db, s, await files(), d.data);
    }),
  );
});
