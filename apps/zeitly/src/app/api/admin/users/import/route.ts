import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp, hasRole, type Session } from '@/lib/auth';
import { ApiError, fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { parseCsv, parseWorkbook } from '@/lib/import-file';
import { toISODate } from '@/domain/time';
import { withCodes } from '@/lib/plan-codes';
import { PlanProblem, straighten, weeksOf } from '@/domain/plan-shapes';
import { firstWeek } from '@/domain/plan-weeks';
import { joinPairs, WEEK_HEADING, weekIn, weekOf } from '@/domain/week-grid';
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

/** The plan in one shape, and its weeks where it has more than one. */
function shapeOf(pasted: string[][], today: string) {
  try {
    const noName: string[] = [];
    const joined = straighten(joinPairs(pasted), noName);
    const several = weeksOf(joined, today);
    return several.length === 1 ? { joined: several[0].lines, several: [], noName } : { joined, several, noName };
  } catch (e) {
    if (e instanceof PlanProblem) throw new ApiError(400, e.message);
    throw e;
  }
}
const AWAY = /^(?:frei|urlaub|ur?|krank(?:enstand)?|kr?|za|zeitausgleich|feiertag|ft|berufsschule|bs|[-–—/]+|0)?$/i;

async function table(s: Session, pasted: string[][], given: Record<string, string> | undefined, more: { sheets?: string[]; sheet?: number } = {}) {
  // an export of bookings, not a list of people
  if (pasted.length > 20_000) return fail(400, `Höchstens ${MAX_STAFF} Personen auf einmal. Bitte die Liste aufteilen.`);
  const today = toISODate(new Date(), 'Europe/Vienna');
  const { joined, several, noName } = shapeOf(pasted, today);
  const team = !hasRole(s.user, 'admin');
  // all weeks at once: a letter means the same in each, and may come up in the last one only
  const { lines: read, codes, ask } = await withCodes(await getDb(), s, several.length ? several.flatMap((w) => w.lines) : joined, given);
  if (ask) return json({ ask: codes, ...more });
  let from = 0;
  const weeks = several.map(({ monday, full, lines }) => {
    const raw = read.slice(from, (from += lines.length));
    const { skip, above, ...t } = staffTable(raw);
    const empty = !t.headers.includes(WEEK_HEADING);
    const days = raw.find((r) => weekIn(r));
    const unread = empty && !!days && raw.slice(raw.indexOf(days) + 1).some((r) => r.slice(weekIn(days)!.first, weekIn(days)!.first + 7).some((c) => !AWAY.test(c.trim())));
    return { week: { monday, full, table: t, columns: guessColumns({ ...t, skip, above }), skip, ...(empty && { empty }), ...(unread && { unread }) }, above };
  });
  const at = firstWeek(weeks.map((w) => w.week), today);
  const { skip, above, ...t } = weeks.length ? { ...weeks[at].week.table, skip: weeks[at].week.skip, above: weeks[at].above } : staffTable(read);
  if (!t.rows.length) return fail(400, 'Keine Personen gefunden. Bitte die Überschriften und die Zeilen darunter kopieren.');
  if (t.rows.length - skip.length > MAX_STAFF) return fail(400, `Höchstens ${MAX_STAFF} Personen auf einmal. Bitte die Liste aufteilen.`);
  if (team && !t.headers.includes(WEEK_HEADING)) return several.length || joined.some((r) => weekIn(r)) ? fail(400, 'In diesem Plan stehen keine Arbeitszeiten.') : fail(403, ONLY_PLANS);
  const columns = guessColumns({ ...t, skip, above });
  return json({ table: t, columns, qualifications: papersIn(t, columns, skip), jobs: jobsIn(t, columns, skip), skip, above, joined: noName, week: several[at]?.monday ?? weekOf(joined, today), ...(weeks.length && { weeks: weeks.map((w) => w.week), at, guessed: !!several[0].guessed }), codes, ...more });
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
