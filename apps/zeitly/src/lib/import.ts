import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { toInstants } from './entries';
import { fmtMonth } from './format';
import { parseDate, parseMinutes, parseTime } from './import-file';
import { inTx, lockedError, lockedMonths, lockUsers } from './locks';
import { listEntries, listUsers, type EntryRow, type PeriodRow } from './repo';
import { addDays, minutesBetween } from '@/domain/time';
import { placeSchema } from '@/domain/places';
import { placeFor } from './places';

export const MAX_ROWS = 50_000;
const column = z.number().int().min(0);

export const importSchema = z.object({
  filename: z.string().max(300).nullable().optional(),
  rows: z.array(z.array(z.string())).max(MAX_ROWS, `Höchstens ${MAX_ROWS} Zeilen auf einmal. Bitte die Datei aufteilen.`),
  mapping: z.object({
    sheet: z.string(),
    date: column,
    start: column.nullable(),
    end: column.nullable(),
    breakMinutes: column.nullable(),
    duration: column.nullable(),
    employee: column.nullable(),
    note: column.nullable(),
    project: column.nullable(),
    defaultUserId: z.string().uuid().nullable(),
    defaultLocation: placeSchema.default('office'),
    dryRun: z.boolean().default(true),
  }),
});
export type ImportRequest = z.infer<typeof importSchema>;

interface PreparedRow {
  row: number;
  userId: string;
  userName: string;
  date: string;
  start: string | null;
  end: string | null;
  startAt: string | null;
  endAt: string | null;
  breakMinutes: number;
  durationMinutes: number | null;
  note: string | null;
  projectId: string | null;
}
export interface RowError {
  row: number;
  error: string;
}
export interface ImportResult {
  dryRun: boolean;
  /** rows that will be (preview) or were (import) booked */
  ok: number;
  /** rows that are already booked exactly like this */
  duplicates: number;
  /** People with bookings before the first day of their time account; those do not change the balance. */
  beforeAccount: string[];
  errorCount: number;
  errors: RowError[];
  sample: PreparedRow[];
  jobId: string | null;
}

const norm = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
/** Cells that people use for "nothing". */
const filled = (s: string | undefined) => (s && !/^[-–—\s]*$/.test(s) ? s.trim() : '');

/** Turns the rows of the file into bookings; what cannot be read is reported with its row. */
async function prepare(db: DbClient, s: Session, req: ImportRequest): Promise<{ prepared: PreparedRow[]; errors: RowError[]; accountFrom: Map<string, string> }> {
  const { mapping, rows } = req;
  const users = await listUsers(db, s.org.id);
  const { rows: projects } = await db.query<{ id: string; code: string; name: string }>(`select id, code, name from zt_projects where org_id = $1`, [s.org.id]);
  const byKey = new Map<string, Set<string>>();
  const add = (key: string | null, id: string) => key && byKey.set(norm(key), (byKey.get(norm(key)) ?? new Set()).add(id));
  for (const u of users) for (const k of [u.email, u.personnel_no, u.name, u.name.split(' ').reverse().join(' '), u.name.replace(/^(.*) (\S+)$/, '$2, $1')]) add(k, u.id);
  const names = new Map(users.map((u) => [u.id, u.name]));
  const projectIds = new Map(projects.flatMap((p) => [[norm(p.name), p.id] as const, [norm(p.code), p.id] as const]));

  const read = (r: string[], rowNo: number): PreparedRow => {
    const cell = (i: number | null) => (i == null ? '' : filled(r[i]));
    const value = <T>(i: number | null, parse: (x: string) => T | null, label: string): T | null => {
      const text = cell(i);
      if (!text) return null;
      const v = parse(text);
      if (v == null) throw new ApiError(400, `${label} nicht erkannt: „${text}“`);
      return v;
    };
    const date = parseDate(cell(mapping.date));
    if (!date) throw new ApiError(400, `Datum nicht erkannt oder nicht im Kalender: „${cell(mapping.date)}“`);
    let userId = mapping.defaultUserId;
    if (mapping.employee != null) {
      const text = cell(mapping.employee);
      const hits = Array.from(byKey.get(norm(text)) ?? []);
      if (hits.length > 1) throw new ApiError(400, `Mehrere Personen passen zu „${text}“. Bitte E-Mail oder Personalnummer verwenden.`);
      userId = hits[0] ?? null;
      if (!userId) throw new ApiError(400, `Mitarbeiter:in nicht gefunden: „${text}“`);
    }
    if (!userId || !names.has(userId)) throw new ApiError(400, 'Mitarbeiter:in nicht gefunden.');
    const start = value(mapping.start, parseTime, 'Beginn');
    const end = value(mapping.end, parseTime, 'Ende');
    const breakMinutes = value(mapping.breakMinutes, parseMinutes, 'Pause') ?? 0;
    const durationMinutes = start ? null : value(mapping.duration, parseMinutes, 'Dauer');
    if (!start && durationMinutes == null) throw new ApiError(400, end ? 'Beginn fehlt' : 'Weder Beginn/Ende noch Dauer vorhanden');
    if (start && !end) throw new ApiError(400, 'Ende fehlt');
    if (durationMinutes != null && durationMinutes > 1440) throw new ApiError(400, 'Die Dauer ist länger als 24 Stunden.');
    const { startAt, endAt } = toInstants({ date, start, end, breakMinutes, type: 'work', location: mapping.defaultLocation }, s.org.time_zone);
    if (startAt && endAt && breakMinutes >= minutesBetween(startAt, endAt)) throw new ApiError(400, 'Die Pause ist so lang wie die Arbeitszeit oder länger.');
    const project = cell(mapping.project);
    return { row: rowNo, userId, userName: names.get(userId)!, date, start, end: start ? end : null, startAt, endAt, breakMinutes, durationMinutes, note: cell(mapping.note).slice(0, 500) || null, projectId: projectIds.get(norm(project)) ?? null };
  };

  const errors: RowError[] = [];
  const prepared: PreparedRow[] = [];
  rows.forEach((r, i) => {
    try {
      prepared.push(read(r, i + 2));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      errors.push({ row: i + 2, error: e.message });
    }
  });
  return { prepared, errors, accountFrom: new Map(users.flatMap((u) => (u.employment?.trackingStart ? [[u.id, u.employment.trackingStart] as const] : []))) };
}

const time = (iso: string) => new Date(iso).getTime();
/** Bookings with a duration only have no times to compare: the same day, length, project and note counts as the same. */
const durationKey = (e: { date: string; durationMinutes: number | null; projectId: string | null; note: string | null }) => JSON.stringify([e.date, e.durationMinutes, e.projectId, norm(e.note ?? '')]);

/** Sorts out rows in closed months, rows that are booked already and rows that overlap with a booking. */
async function check(c: DbClient, s: Session, prepared: PreparedRow[]): Promise<{ fresh: PreparedRow[]; duplicates: number; errors: RowError[] }> {
  const fresh: PreparedRow[] = [];
  const errors: RowError[] = [];
  let duplicates = 0;
  const byUser = new Map<string, PreparedRow[]>();
  for (const p of prepared) {
    const list = byUser.get(p.userId);
    if (list) list.push(p);
    else byUser.set(p.userId, [p]);
  }
  for (const [userId, rows] of byUser) {
    const dates = rows.map((r) => r.date).sort();
    const [from, to] = [dates[0], dates[dates.length - 1]];
    const closed = new Set((await lockedMonths(c, s, userId, from, to)).map((p) => `${p.year}-${String(p.month).padStart(2, '0')}`));
    const existing = await listEntries(c, s.org.id, userId, addDays(from, -1), addDays(to, 1));
    const booked = existing.filter((e) => e.start_at && e.end_at && e.type !== 'oncall').map((e) => ({ from: time(e.start_at!), to: time(e.end_at!), inFile: false }));
    const durations = new Map<string, number>();
    for (const e of existing) {
      if (e.start_at || e.duration_minutes == null) continue;
      const key = durationKey({ date: e.date, durationMinutes: e.duration_minutes, projectId: e.project_id, note: e.note });
      durations.set(key, (durations.get(key) ?? 0) + 1);
    }
    for (const r of rows) {
      const month = r.date.slice(0, 7);
      if (closed.has(month)) {
        errors.push({ row: r.row, error: `${fmtMonth(Number(month.slice(0, 4)), Number(month.slice(5)))} ist freigegeben und gesperrt.` });
        continue;
      }
      if (r.startAt && r.endAt) {
        const [a, b] = [time(r.startAt), time(r.endAt)];
        const hits = booked.filter((x) => x.from < b && x.to > a);
        if (hits.some((x) => x.from === a && x.to === b)) duplicates++;
        else if (hits.length) errors.push({ row: r.row, error: `Überschneidet sich mit einer ${hits[0].inFile ? 'anderen Zeile der Datei' : 'vorhandenen Buchung'}.` });
        else {
          booked.push({ from: a, to: b, inFile: true });
          fresh.push(r);
        }
        continue;
      }
      // the same line twice in one file is two bookings; a line is only skipped for one that is booked already
      const left = durations.get(durationKey(r)) ?? 0;
      if (left) {
        durations.set(durationKey(r), left - 1);
        duplicates++;
      } else fresh.push(r);
    }
  }
  return { fresh: fresh.sort((a, b) => a.row - b.row), duplicates, errors };
}

/** Preview (dryRun) and import run the same checks, so the preview promises exactly what the import does. */
export async function runImport(db: DbClient, s: Session, actor: AuditActor, req: ImportRequest): Promise<ImportResult> {
  if (!hasRole(s.user, 'admin')) throw new ApiError(403, 'Keine Berechtigung.');
  const { dryRun } = req.mapping;
  const read = await prepare(db, s, req);
  const result = (r: Awaited<ReturnType<typeof check>>, jobId: string | null): ImportResult => {
    const errors = [...read.errors, ...r.errors].sort((a, b) => a.row - b.row);
    const early = r.fresh.filter((p) => p.date < (read.accountFrom.get(p.userId) ?? ''));
    return { dryRun, ok: r.fresh.length, duplicates: r.duplicates, beforeAccount: Array.from(new Set(early.map((p) => p.userName))), errorCount: errors.length, errors: errors.slice(0, 200), sample: r.fresh.slice(0, 20), jobId };
  };
  if (dryRun) return result(await check(db, s, read.prepared), null);
  return inTx(db, async (c) => {
    await lockUsers(c, read.prepared.map((p) => p.userId));
    const checked = await check(c, s, read.prepared);
    const res = result(checked, null);
    const { rows } = await c.query<{ id: string }>(
      `insert into zt_import_jobs (org_id, created_by, filename, mapping, rows_total, rows_imported, rows_skipped, errors) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [s.org.id, s.user.id, req.filename ?? null, JSON.stringify(req.mapping), req.rows.length, res.ok, req.rows.length - res.ok, JSON.stringify(res.errors)],
    );
    const jobId = rows[0].id;
    for (let i = 0; i < checked.fresh.length; i += 1000) {
      await c.query(
        `insert into zt_time_entries (org_id, user_id, date, start_at, end_at, break_minutes, duration_minutes, type, location, project_id, note, source, created_by, import_job_id)
         select $1, r."userId", r.date, r."startAt", r."endAt", r."breakMinutes", r."durationMinutes", 'work', $2, r."projectId", r.note, 'import', $3, $4
         from jsonb_to_recordset($5::jsonb) as r("userId" uuid, date date, "startAt" timestamptz, "endAt" timestamptz, "breakMinutes" int, "durationMinutes" int, "projectId" uuid, note text)`,
        [s.org.id, placeFor(s.org, req.mapping.defaultLocation), s.user.id, jobId, JSON.stringify(checked.fresh.slice(i, i + 1000))],
      );
    }
    await c.query(
      `insert into zt_audit_log (org_id, actor_id, actor_email, action, entity, entity_id, after, ip)
       select org_id, $2, $3, 'entry.create', 'time_entry', id::text, to_jsonb(e), $4 from zt_time_entries e where import_job_id = $1`,
      [jobId, actor.id, actor.email, actor.ip ?? null],
    );
    await audit(c, actor, s.org.id, 'import.run', 'import', jobId, null, { filename: req.filename, rows: req.rows.length, imported: res.ok, duplicates: res.duplicates, errors: res.errorCount });
    return { ...res, jobId };
  });
}

/** Removes all bookings of one import again. Refused as a whole when one of their months is closed. */
export async function undoImport(db: DbClient, s: Session, actor: AuditActor, jobId: string): Promise<{ removed: number }> {
  if (!hasRole(s.user, 'admin')) throw new ApiError(403, 'Keine Berechtigung.');
  const own = async (c: DbClient) => (await c.query<EntryRow>(`select * from zt_time_entries where org_id = $1 and import_job_id = $2 and deleted_at is null`, [s.org.id, jobId])).rows;
  return inTx(db, async (c) => {
    const { rows: jobs } = await c.query<{ undone_at: string | null }>(`select undone_at from zt_import_jobs where org_id = $1 and id = $2`, [s.org.id, jobId]);
    if (!jobs[0]) throw new ApiError(404, 'Import nicht gefunden.');
    await lockUsers(c, (await own(c)).map((e) => e.user_id));
    const entries = await own(c);
    if (!entries.length) throw new ApiError(409, 'Von diesem Import sind keine Buchungen mehr vorhanden.');
    const locked = new Map<string, PeriodRow>();
    for (const key of new Set(entries.map((e) => `${e.user_id} ${e.date.slice(0, 7)}-01`))) {
      const [userId, day] = key.split(' ');
      for (const p of await lockedMonths(c, s, userId, day, day)) locked.set(`${p.year}-${p.month}`, p);
    }
    if (locked.size) throw lockedError(s, Array.from(locked.values()), 'other');
    await c.query(
      `insert into zt_audit_log (org_id, actor_id, actor_email, action, entity, entity_id, before, ip)
       select org_id, $2, $3, 'entry.delete', 'time_entry', id::text, to_jsonb(e), $4 from zt_time_entries e where import_job_id = $1 and deleted_at is null`,
      [jobId, actor.id, actor.email, actor.ip ?? null],
    );
    await c.query(`update zt_time_entries set deleted_at = now(), updated_at = now() where org_id = $1 and import_job_id = $2 and deleted_at is null`, [s.org.id, jobId]);
    await c.query(`update zt_import_jobs set undone_at = now() where id = $1`, [jobId]);
    await audit(c, actor, s.org.id, 'import.undo', 'import', jobId, null, { removed: entries.length });
    return { removed: entries.length };
  });
}

export interface ImportJob {
  id: string;
  filename: string | null;
  created_at: string;
  undone_at: string | null;
  rows_total: number;
  rows_imported: number;
  by_name: string | null;
  /** bookings of the import that still exist */
  present: number;
}

export async function listImports(db: DbClient, orgId: string): Promise<ImportJob[]> {
  const { rows } = await db.query<ImportJob>(
    `select j.id, j.filename, j.created_at, j.undone_at, j.rows_total, j.rows_imported, u.name as by_name,
            (select count(*) from zt_time_entries e where e.import_job_id = j.id and e.deleted_at is null)::int as present
     from zt_import_jobs j left join zt_users u on u.id = j.created_by where j.org_id = $1 order by j.created_at desc limit 10`,
    [orgId],
  );
  return rows;
}
