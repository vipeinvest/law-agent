import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, unauthorized } from '@/lib/api';
import { canDistribute, deleteDocuments, readDocument } from '@/lib/documents';
import { fileSafe } from '@/lib/export/common';

export const dynamic = 'force-dynamic';

const isId = (id: string) => z.string().uuid().safeParse(id).success;

/** The PDF, for the person it belongs to and for those who hand documents out; `?save=1` as a download. */
export const GET = handler(async (req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!isId(params.id)) return fail(404, 'Dokument nicht gefunden.');
  const d = await readDocument(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, params.id);
  const save = new URL(req.url).searchParams.get('save') === '1';
  return new Response(Buffer.from(d.content), {
    headers: { 'content-type': 'application/pdf', 'content-disposition': `${save ? 'attachment' : 'inline'}; filename="${fileSafe(`${d.title} ${d.name}`)}.pdf"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });
});

export const DELETE = handler(async (_req, { params }) => {
  const s = await apiSession();
  if (!s || !canDistribute(s.user)) return unauthorized();
  if (!isId(params.id)) return fail(404, 'Dokument nicht gefunden.');
  await deleteDocuments(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, [params.id]);
  return json({ ok: true });
});
