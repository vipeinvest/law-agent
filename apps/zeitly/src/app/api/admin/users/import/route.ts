import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { parseCsv, parseWorkbook } from '@/lib/import-file';
import { toISODate } from '@/domain/time';
import { weekOf } from '@/domain/week-grid';
import { guessColumns, handTyped, importStaff, jobsIn, MAX_STAFF, papersIn, staffSchema, staffSheet, staffTable } from '@/lib/staff-import';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const unreadable = (e: unknown) => {
  if (e instanceof ApiError) throw e;
  return [];
};

const textSchema = z.object({ text: z.string().min(1).max(500_000) });

function table(raw: string[][], more: { sheets?: string[]; sheet?: number } = {}) {
  const { skip, above, ...t } = staffTable(raw);
  if (!t.rows.length) return fail(400, 'Keine Personen gefunden. Bitte die Überschriften und die Zeilen darunter kopieren.');
  if (t.rows.length - skip.length > MAX_STAFF) return fail(400, `Höchstens ${MAX_STAFF} Personen auf einmal. Bitte die Liste aufteilen.`);
  const columns = guessColumns({ ...t, skip });
  return json({ table: t, columns, qualifications: papersIn(t, columns, skip), jobs: jobsIn(t, columns, skip), skip, above, week: weekOf(raw, toISODate(new Date(), 'Europe/Vienna')), ...more });
}

/** A file or pasted text gives the table back; the table with its columns checks (dryRun) or creates the people. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) return fail(400, 'Datei fehlt.');
    if (file.size > 4 * 1024 * 1024) return fail(400, 'Datei größer als 4 MB.');
    const sheets = await parseWorkbook(await file.arrayBuffer(), file.name, { oneColumn: true }).catch(unreadable);
    if (sheets.length) {
      const raw = sheets.map((x) => [...(x.above ?? []), x.headers, ...x.rows]);
      const wanted = Number(form.get('sheet') ?? NaN);
      const at = raw[wanted] ? wanted : staffSheet(raw);
      return table(raw[at], { sheets: sheets.map((x) => x.sheet), sheet: at });
    }
    return fail(400, 'Keine Daten in der Datei gefunden. Bitte als Excel (.xlsx) oder CSV speichern.');
  }
  const b = await parseBody(req, z.union([textSchema, staffSchema]));
  if ('text' in b) return table(parseCsv(handTyped(b.text)));
  return json(await importStaff(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b));
});
