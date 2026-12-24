import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { parseCsv, parseWorkbook } from '@/lib/import-file';
import { guessColumns, importStaff, MAX_STAFF, staffSchema, withHeaders } from '@/lib/staff-import';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const unreadable = (e: unknown) => {
  if (e instanceof ApiError) throw e;
  return [];
};

const textSchema = z.object({ text: z.string().min(1).max(500_000) });

function table(headers: string[], rows: string[][]) {
  const t = withHeaders({ headers, rows });
  if (!t.rows.length) return fail(400, 'Keine Personen gefunden. Bitte die Überschriften und die Zeilen darunter kopieren.');
  if (t.rows.length > MAX_STAFF) return fail(400, `Höchstens ${MAX_STAFF} Personen auf einmal. Bitte die Liste aufteilen.`);
  return json({ table: t, columns: guessColumns(t) });
}

/** A file or pasted text gives the table back; the table with its columns checks (dryRun) or creates the people. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
    const file = (await req.formData()).get('file');
    if (!(file instanceof File)) return fail(400, 'Datei fehlt.');
    if (file.size > 4 * 1024 * 1024) return fail(400, 'Datei größer als 4 MB.');
    const [sheet] = await parseWorkbook(await file.arrayBuffer(), file.name, { oneColumn: true }).catch(unreadable);
    return sheet ? table(sheet.headers, sheet.rows) : fail(400, 'Keine Daten in der Datei gefunden. Bitte als Excel (.xlsx) oder CSV speichern.');
  }
  const b = await parseBody(req, z.union([textSchema, staffSchema]));
  if ('text' in b) {
    const [headers = [], ...rows] = parseCsv(b.text);
    return table(headers, rows);
  }
  return json(await importStaff(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b));
});
