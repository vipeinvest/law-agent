import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { importSchema, MAX_ROWS, runImport, undoImport } from '@/lib/import';
import { parseWorkbook } from '@/lib/import-file';
import { listUsers } from '@/lib/repo';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const unreadable = (e: unknown) => {
  if (e instanceof ApiError) throw e;
  return [];
};

/** Upload (multipart) reads the file; JSON with mapping and rows checks (dryRun) or imports. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const db = await getDb();
  if (!(req.headers.get('content-type') || '').includes('multipart/form-data')) {
    return json(await runImport(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, await parseBody(req, importSchema)));
  }
  const file = (await req.formData()).get('file');
  if (!(file instanceof File)) return fail(400, 'Datei fehlt.');
  if (file.size > 8 * 1024 * 1024) return fail(400, 'Datei größer als 8 MB.');
  const sheets = await parseWorkbook(await file.arrayBuffer(), file.name).catch(unreadable);
  if (!sheets.length) return fail(400, 'Keine Daten in der Datei gefunden. Bitte als Excel (.xlsx) oder CSV speichern.');
  if (sheets.some((sh) => sh.rows.length > MAX_ROWS)) return fail(400, `Höchstens ${MAX_ROWS} Zeilen auf einmal. Bitte die Datei aufteilen.`);
  const users = await listUsers(db, s.org.id);
  return json({ filename: file.name, sheets, users: users.map((u) => ({ id: u.id, name: u.name, email: u.email, personnelNo: u.personnel_no })) });
});

/** Undo: DELETE /api/admin/import?id=… */
export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const id = z.string().uuid().safeParse(new URL(req.url).searchParams.get('id'));
  if (!id.success) return fail(400, 'id erforderlich.');
  return json(await undoImport(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, id.data));
});
