import { getDb } from '@/db/client';
import { clientIp } from '@/lib/auth';
import { fail, handler, json } from '@/lib/api';
import { removeDocument, resolveToken, uploadDocument } from '@/lib/onboarding';
import type { DocKind } from '@/domain/onboarding';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export const POST = handler(async (req, { params }) => {
  const db = await getDb();
  const ctx = await resolveToken(db, params.token);
  const form = await req.formData();
  const file = form.get('file');
  const kind = String(form.get('kind') || 'other') as DocKind;
  if (!(file instanceof File)) return fail(400, 'Datei fehlt.');
  const content = new Uint8Array(await file.arrayBuffer());
  const res = await uploadDocument(db, ctx, kind, file.name || `${kind}.jpg`, file.type || 'image/jpeg', content, clientIp());
  return json({ file: { id: res.file.id, kind: res.file.kind, filename: res.file.filename, mime: res.file.mime, size: res.file.size_bytes, createdAt: res.file.created_at }, extracted: res.extracted, suggestions: res.suggestions }, { status: 201 });
});

export const DELETE = handler(async (req, { params }) => {
  const db = await getDb();
  const ctx = await resolveToken(db, params.token);
  const id = new URL(req.url).searchParams.get('id');
  if (!id) return fail(404, 'Datei nicht gefunden.');
  await removeDocument(db, ctx, id, clientIp());
  return json({ ok: true });
});
