import { getDb } from '@/db/client';
import { apiSession } from '@/lib/auth';
import { ApiError, handler, json, unauthorized } from '@/lib/api';
import { canDistribute, documentSchema, formData, proposeDocuments, uploadForm, uploadsOf } from '@/lib/documents';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Reads payslips and proposes whose pages they are. Nothing is kept. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s || !canDistribute(s.user)) return unauthorized();
  const form = await uploadForm(req);
  const d = documentSchema.safeParse(formData(form));
  if (!d.success) throw new ApiError(400, 'Bitte Zeitraum oder Bezeichnung angeben.');
  return json(await proposeDocuments(await getDb(), s, await uploadsOf(form), d.data));
});
