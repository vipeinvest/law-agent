import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp, hasRole, type Session } from '@/lib/auth';
import { ApiError, fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { parseCsv, parseWorkbook } from '@/lib/import-file';
import { toISODate } from '@/domain/time';
import { withCodes } from '@/lib/plan-codes';
import { straighten } from '@/domain/plan-shapes';
import { joinPairs, WEEK_HEADING, weekOf } from '@/domain/week-grid';
import { guessColumns, handTyped, importStaff, jobsIn, MAX_STAFF, ONLY_PLANS, papersIn, readTeamPlan, staffSchema, staffSheet, staffTable } from '@/lib/staff-import';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const unreadable = (e: unknown) => {
  if (e instanceof ApiError) throw e;
  return [];
};

/** What the letters of a plan mean, typed by whoever brings it. */
const codesSchema = z.record(z.string().min(1).max(5), z.string().max(60)).refine((c) => Object.keys(c).length <= 40);
const textSchema = z.object({ text: z.string().min(1).max(500_000), codes: codesSchema.optional() });

async function table(s: Session, pasted: string[][], given: Record<string, string> | undefined, more: { sheets?: string[]; sheet?: number } = {}) {
  const joined = straighten(joinPairs(pasted));
  const { lines: raw, codes, ask } = await withCodes(await getDb(), s, joined, given);
  if (ask) return json({ ask: codes, ...more });
  const { skip, above, ...t } = staffTable(raw);
  if (!t.rows.length) return fail(400, 'Keine Personen gefunden. Bitte die Überschriften und die Zeilen darunter kopieren.');
  if (t.rows.length - skip.length > MAX_STAFF) return fail(400, `Höchstens ${MAX_STAFF} Personen auf einmal. Bitte die Liste aufteilen.`);
  if (!hasRole(s.user, 'admin') && !t.headers.includes(WEEK_HEADING)) return fail(403, ONLY_PLANS);
  const columns = guessColumns({ ...t, skip });
  return json({ table: t, columns, qualifications: papersIn(t, columns, skip), jobs: jobsIn(t, columns, skip), skip, above, week: weekOf(joined, toISODate(new Date(), 'Europe/Vienna')), codes, ...more });
}

/** A file or pasted text gives the table back; the table with its columns checks (dryRun) or creates the people. Whoever leads a team only reads its weekly plan. */
export const POST = handler(async (req) => {
  const s = await apiSession('manager');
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
      const codes = form.get('codes');
      const given = typeof codes === 'string' ? z.string().transform((t, c) => { try { return JSON.parse(t) as unknown; } catch { c.addIssue({ code: 'custom' }); return z.NEVER; } }).pipe(codesSchema).safeParse(codes) : null;
      if (given && !given.success) return fail(400, 'Die Kürzel sind nicht lesbar.');
      return table(s, raw[at], given?.data, { sheets: sheets.map((x) => x.sheet), sheet: at });
    }
    return fail(400, 'Keine Daten in der Datei gefunden. Bitte als Excel (.xlsx) oder CSV speichern.');
  }
  const b = await parseBody(req, z.union([textSchema, staffSchema]));
  if ('text' in b) return table(s, parseCsv(handTyped(b.text)), b.codes);
  if (!hasRole(s.user, 'admin')) return json(await readTeamPlan(await getDb(), s, b));
  return json(await importStaff(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b));
});
