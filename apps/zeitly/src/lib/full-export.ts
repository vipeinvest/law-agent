import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { RECEIPT_TYPES } from '@/domain/expenses';
import { DOC_LABELS } from '@/domain/onboarding';
import { ACTION_LABELS } from './audit-labels';
import { listDepartments } from './departments';
import { fileSafe } from './export/common';
import { csvLines, csvRows } from './export/csv';
import { buildPersonnelSheetPdf } from './export/personnel-pdf';
import { listExpenses, receiptFiles } from './expenses';
import { personTables, type Cell } from './export/tables';
import { zipStream, type ZipPart } from './export/zip';
import { fmtDate, fmtDateTime, ROLE_LABELS } from './format';
import type { OrgRow, UserRow } from './org';
import { ratedProjects } from './project-report';
import { groupsOf } from './rate-groups';
import { listProjects } from './repo';
import { getFileWithContent, getProfile, listFiles } from './repo-v2';

/**
 * Everything stored about a company, or about one person, as one ZIP: tables for spreadsheets, documents as files and
 * the raw records as JSON. It is made while it is sent, a few people at a time, so its size does not matter. Records
 * changed in the meantime may be in it in their earlier or their later form.
 */

/** Records of people; `whole` = only in the export of the company. */
const PERSON_TABLES: Array<{ table: string; key?: string; whole?: boolean; only?: string; batch?: number }> = [
  { table: 'zt_users', key: 'id' },
  { table: 'zt_time_entries' },
  { table: 'zt_absences' },
  { table: 'zt_periods', batch: 1 }, // with the whole month as it was approved
  { table: 'zt_payroll_reports' },
  { table: 'zt_pay_items' },
  { table: 'zt_payroll_questions' },
  { table: 'zt_vacation_bookings' },
  { table: 'zt_overtime_decisions' },
  { table: 'zt_account_bookings' },
  { table: 'zt_corrections' },
  { table: 'zt_timers' },
  { table: 'zt_shifts', only: `status = 'published'` },
  { table: 'zt_oncall' },
  { table: 'zt_casual_days' },
  { table: 'zt_trips' },
  { table: 'zt_journeys' },
  { table: 'zt_expenses' },
  { table: 'zt_work_slips', whole: true }, // about customers, with their signature
  { table: 'zt_availability' },
  { table: 'zt_shift_offers', whole: true }, // names who dropped out
  { table: 'zt_shift_handovers' },
  { table: 'zt_shift_swaps', whole: true }, // about two people
  { table: 'zt_notice_recipients' },
  { table: 'zt_documents' },
  { table: 'zt_files' },
  { table: 'zt_employee_profiles' },
  { table: 'zt_onboarding' },
  { table: 'zt_sessions' },
  { table: 'zt_calendar_links' },
  { table: 'zt_user_qualifications' },
  { table: 'zt_youth_records' },
  { table: 'zt_sick_claims' },
  { table: 'zt_pay_terms' },
  { table: 'zt_contract_dates' },
];
const COMPANY_TABLES = ['zt_orgs', 'zt_departments', 'zt_qualifications', 'zt_projects', 'zt_rate_groups', 'zt_holidays', 'zt_shift_templates', 'zt_tablets', 'zt_notices', 'zt_deputies', 'zt_import_jobs', 'zt_mail_log', 'zt_orders', 'zt_api_keys'];
/** Short-lived or worthless without the running app. */
export const NOT_EXPORTED = ['zt_login_codes', 'zt_signups', 'zt_rate_limits', 'zt_client_actions', 'zt_pins', 'zt_adviser_links', 'zt_join_links', 'zt_jobs', 'zt_closed_orgs'];
/** The files themselves are in the ZIP; the others are secrets. */
const LEFT_OUT = ['content', 'token_hash', 'code_hash', 'pin_hash', 'key_hash'];
export const EXPORTED = [...PERSON_TABLES.map((t) => t.table), ...COMPANY_TABLES, 'zt_audit_log'];

const PEOPLE = 10;
const LOG_LINES = 500;

export interface ExportScope {
  org: OrgRow;
  /** Only this person; null = the whole company. */
  person: UserRow | null;
}

async function people(db: DbClient, { org, person }: ExportScope): Promise<UserRow[]> {
  return person ? [person] : (await db.query<UserRow>(`select * from zt_users where org_id = $1 order by name, id`, [org.id])).rows.sort(byName);
}

function* groups<T>(list: T[], size: number): Generator<T[]> {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

async function columnsOf(db: DbClient, table: string): Promise<string[]> {
  const { rows } = await db.query<{ column_name: string }>(`select column_name from information_schema.columns where table_schema = current_schema() and table_name = $1 order by ordinal_position`, [table]);
  return rows.map((r) => r.column_name).filter((c) => !LEFT_OUT.includes(c));
}
/** Rows as the database writes them in JSON: times and numbers in full. */
async function records(db: DbClient, table: string, columns: string[], where: string, params: unknown[]): Promise<string[]> {
  const order = ['date', 'at', 'created_at'].find((c) => columns.includes(c)) ?? columns[0];
  const { rows } = await db.query<{ j: string }>(`select row_to_json(t)::text as j from (select ${columns.map((c) => `"${c}"`).join(', ')} from ${table} where ${where} order by "${order}") t`, params);
  return rows.map((r) => r.j);
}
async function* jsonList(chunks: AsyncIterable<string[]>): AsyncGenerator<string> {
  let first = true;
  yield '[';
  for await (const c of chunks) {
    if (!c.length) continue;
    yield `${first ? '' : ','}\n${c.join(',\n')}`;
    first = false;
  }
  yield '\n]\n';
}

interface LogLine {
  id: number;
  j: string;
  at: string;
  who: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  ip: string | null;
}
/** The log in order, in parts. Of a single person only what was done, not what stood there before and after. */
async function* logLines(db: DbClient, { org, person }: ExportScope): AsyncGenerator<LogLine[]> {
  const mine = `(a.actor_id = $4 or (a.entity in ('time_entry','absence','period','user','vacation','correction','availability','qualification') and (a.after->>'user_id' = $4::text or a.before->>'user_id' = $4::text or a.entity_id = $4::text)) or (a.action like 'deputy.%' and $4::text in (a.after->>'deputy_id', a.before->>'deputy_id')))`;
  for (let last = 0; ; ) {
    const { rows } = await db.query<LogLine>(
      `select a.id, ${person ? `json_build_object('at', a.at, 'actor_email', a.actor_email, 'action', a.action, 'entity', a.entity, 'entity_id', a.entity_id)` : 'row_to_json(a)'}::text as j,
              a.at, coalesce(a.actor_email, u.name) as who, a.action, a.entity, a.entity_id, a.ip
         from zt_audit_log a left join zt_users u on u.id = a.actor_id
        where a.org_id = $1 and a.id > $2 ${person ? `and ${mine}` : ''} order by a.id limit $3`,
      [org.id, last, LOG_LINES, ...(person ? [person.id] : [])],
    );
    if (rows.length) yield rows;
    if (rows.length < LOG_LINES) return;
    last = rows.at(-1)!.id;
  }
}

/** A name that is not taken yet in its folder. */
function free(taken: Set<string>, name: string, ending = ''): string {
  let out = `${name}${ending}`;
  for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${name}_${n}${ending}`;
  taken.add(out.toLowerCase());
  return out;
}

const text = (v: Cell) => (typeof v === 'number' ? String(v).replace('.', ',') : (v ?? ''));

async function* parts(db: DbClient, scope: ExportScope, now: Date): AsyncGenerator<ZipPart> {
  const { org, person } = scope;
  const tz = org.time_zone;
  const users = await people(db, scope);
  const projects = await listProjects(db, org.id);
  const byId = new Map(users.map((u) => [u.id, u]));
  yield { name: 'LIESMICH.txt', content: Buffer.from(readme(scope, now), 'utf8') };

  // tables for spreadsheets
  const csv = async function* (head: string[], chunks: AsyncIterable<Cell[][]>): AsyncGenerator<string> {
    yield csvRows(head, []);
    for await (const c of chunks) if (c.length) yield `\r\n${csvLines(c.map((r) => r.map(text)))}`;
  };
  if (!person) {
    const departments = new Map((await listDepartments(db, org.id)).map((d) => [d.id, d.name]));
    const groups = await groupsOf(db, org.id);
    const rows = users.map((u): Cell[] => [u.name, u.personnel_no, u.email, u.phone ?? '', ROLE_LABELS[u.role], (u.department_id && departments.get(u.department_id)) || '', (u.manager_id && byId.get(u.manager_id)?.name) || '', u.employment?.startDate ? fmtDate(u.employment.startDate) : '', u.employment?.endDate ? fmtDate(u.employment.endDate) : '', u.active ? 'ja' : 'nein', (u.employment?.stays ?? []).map((x) => `${x.startDate ? fmtDate(x.startDate) : ''} bis ${fmtDate(x.endDate!)}`).join(', '), groups.get(u.id)?.name ?? '']);
    yield { name: 'Tabellen/Personen.csv', content: Buffer.from(csvRows(['Person', 'Personalnummer', 'E-Mail', 'Telefon', 'Rolle', 'Abteilung', 'Vorgesetzt', 'Eintritt', 'Austritt', 'Aktiv', 'Frühere Beschäftigungen', 'Satzgruppe'], rows.map((r) => r.map(text)))) };
    const rated = await ratedProjects(db, org.id);
    const amount = (x: number | null) => (x === null ? '' : String(x).replace('.', ','));
    const hours = (minutes: number | null) => (minutes === null ? null : Math.round(minutes / 0.6) / 100);
    yield { name: 'Tabellen/Projekte.csv', content: Buffer.from(csvRows(['Nummer', 'Name', 'Kunde', 'Kostenstelle', 'Stundensatz netto', 'Satz Lehrlinge und Hilfskräfte', 'Satz Reisezeit', 'Satz je Gruppe', 'Pauschale pro Monat', 'Stunden pro Monat', 'Festpreis', 'Stundenbudget', 'Davon vor Fairhours', 'Aktiv'], rated.filter((p) => projects.some((x) => x.id === p.id)).map((p) => [p.code, p.name, p.customer, p.cost_center, ...[p.rate, p.helperRate, p.travelRate].map(amount), p.byGroup ? 'ja' : '', ...[p.monthlyPrice, hours(p.plannedMinutes), p.fixedPrice, hours(p.budgetMinutes), hours(p.priorMinutes)].map(amount), p.active ? 'ja' : 'nein'].map((v) => v ?? '')))) };
  }
  for (const t of personTables(db, org, projects, { drafts: !person })) {
    const rows = async function* () {
      for (const g of groups(users, PEOPLE)) {
        const found = await t.rows(g.map((u) => u.id));
        yield g.flatMap((u) => found.filter((r) => r.userId === u.id).map((r) => (person ? r.cells : [u.name, u.personnel_no, ...r.cells])));
      }
    };
    yield { name: `Tabellen/${t.name}.csv`, content: csv(person ? t.head : ['Person', 'Personalnummer', ...t.head], rows()) };
  }
  const log = async function* () {
    for await (const lines of logLines(db, scope)) yield lines.map((l): Cell[] => [fmtDateTime(l.at, tz), l.who, ACTION_LABELS[l.action] ?? l.action, l.entity, l.entity_id, ...(person ? [] : [l.ip])]);
  };
  yield { name: 'Tabellen/Protokoll.csv', content: csv(['Zeitpunkt', 'Wer', 'Vorgang', 'Bereich', 'Kennung', ...(person ? [] : ['IP-Adresse'])], log()) };

  // documents and uploads, one after the other
  const folders = new Set<string>();
  const failed: string[] = [];
  for (const u of users) {
    const folder = person ? 'Dokumente' : `Personen/${free(folders, fileSafe([u.name, u.personnel_no].filter(Boolean).join('_')) || 'Person')}`;
    const taken = new Set<string>();
    const profile = await getProfile(db, org.id, u.id);
    const files = await listFiles(db, org.id, u.id);
    if (profile?.submitted_at) {
      const sheet = await buildPersonnelSheetPdf(org, u, profile, files).catch((e) => void console.error('[export] personnel sheet', e));
      if (sheet) yield { name: `${folder}/${free(taken, 'Personalstammblatt', '.pdf')}`, content: sheet };
      else failed.push(`Personalstammblatt ${u.name}: Die Angaben stehen in Daten/employee_profiles.json.`);
    }
    for (const f of files) {
      const full = await getFileWithContent(db, org.id, f.id);
      const [, name, ending] = f.filename.match(/^(.*?)(\.[A-Za-z0-9]{1,5})?$/s) ?? [];
      if (full) yield { name: `${folder}/Unterlagen/${free(taken, fileSafe(`${DOC_LABELS[f.kind]?.split(/ [(/]/)[0] ?? f.kind} ${name ?? ''}`), ending)}`, content: full.content };
    }
    const { rows } = await db.query<{ id: string; title: string }>(`select id, title from zt_documents where org_id = $1 and user_id = $2 order by coalesce(month, created_at::date), created_at`, [org.id, u.id]);
    for (const d of rows) {
      const { rows: content } = await db.query<{ content: Uint8Array | string }>(`select content from zt_documents where id = $1`, [d.id]);
      const c = content[0]?.content;
      if (c) yield { name: `${folder}/${free(taken, fileSafe(d.title) || 'Dokument', '.pdf')}`, content: typeof c === 'string' ? Buffer.from(c.replace(/^\\x/, ''), 'hex') : c };
    }
    yield* receiptFiles(db, await listExpenses(db, org.id, '1900-01-01', '9999-12-31', [u.id]), (x) => `${folder}/Belege/${free(taken, fileSafe(`${x.date} ${x.purpose}`).slice(0, 80) || 'Beleg', `.${RECEIPT_TYPES[x.receipt!]}`)}`);
  }

  // the records as they are stored
  const file = (table: string) => `Daten/${table.slice(3)}.json`;
  for (const { table, key = 'user_id', whole, only, batch = PEOPLE } of PERSON_TABLES) {
    if (whole && person) continue;
    const columns = await columnsOf(db, table);
    const chunks = async function* () {
      for (const g of groups(users, batch)) yield await records(db, table, columns, `${key} = any($1::uuid[])${only && person ? ` and ${only}` : ''}`, [g.map((u) => u.id)]);
    };
    yield { name: file(table), content: jsonList(chunks()) };
  }
  if (person) {
    const columns = await columnsOf(db, 'zt_deputies');
    const mine = async function* () {
      yield await records(db, 'zt_deputies', columns, `org_id = $1 and $2::uuid in (user_id, deputy_id)`, [org.id, person.id]);
    };
    yield { name: file('zt_deputies'), content: jsonList(mine()) };
  }
  for (const table of person ? [] : COMPANY_TABLES) {
    const columns = await columnsOf(db, table);
    const chunks = async function* () {
      yield await records(db, table, columns, `${table === 'zt_orgs' ? 'id' : 'org_id'} = $1`, [org.id]);
    };
    yield { name: file(table), content: jsonList(chunks()) };
  }
  if (!person) {
    // those about a person stand with the records of people
    const general = async function* () {
      yield await records(db, 'zt_payroll_questions', await columnsOf(db, 'zt_payroll_questions'), 'user_id is null and org_id = $1', [org.id]);
    };
    yield { name: file('zt_payroll_questions_allgemein'), content: jsonList(general()) };
  }
  const raw = async function* () {
    for await (const lines of logLines(db, scope)) yield lines.map((l) => l.j);
  };
  yield { name: file('zt_audit_log'), content: jsonList(raw()) };
  if (failed.length) yield { name: 'HINWEISE.txt', content: Buffer.from(failed.join('\r\n'), 'utf8') };
}

function readme({ org, person }: ExportScope, now: Date): string {
  const made = `Erstellt am ${fmtDateTime(now.toISOString(), org.time_zone)} mit Fairhours.`;
  const lines = person
    ? [
        `Datenauskunft für ${person.name}, ${org.legal_name || org.name}`,
        made,
        '',
        'Diese Datei enthält, was in Fairhours über diese Person gespeichert ist (Art. 15 und 20 DSGVO, § 26 Abs 8 AZG).',
        '',
        'Tabellen    Arbeitszeiten, Abwesenheiten, Monate und mehr zum Öffnen in Excel',
        'Dokumente   Lohnzettel, andere Dokumente, Personalfragebogen, hochgeladene Unterlagen und Belege',
        'Daten       dieselben Angaben vollständig in maschinenlesbarer Form (JSON)',
        '',
        'Zwecke, Empfänger, Speicherdauer und Rechte stehen in der Datenschutzinformation des Arbeitgebers.',
        'Notizen und Begründungen können andere Personen nennen. Bitte vor der Weitergabe an Dritte ansehen.',
      ]
    : [
        `Alle Daten von ${org.legal_name || org.name}`,
        made,
        '',
        'Tabellen    Arbeitszeiten, Abwesenheiten, Monate, Dienstplan und mehr zum Öffnen in Excel',
        'Personen    je Person ein Ordner mit Lohnzetteln, Dokumenten, Personalfragebogen, Unterlagen und Belegen',
        'Daten       alle Datensätze vollständig in maschinenlesbarer Form (JSON), eine Datei je Tabelle',
        '',
        'Freigegebene Monate stehen in Daten/periods.json im Feld "snapshot" so, wie sie freigegeben wurden.',
        'Unterschriftsreife Arbeitszeitaufzeichnungen als PDF gibt es unter Export → Prüfmappe.',
        'Nicht enthalten sind Zugangsgeheimnisse wie Anmeldecodes und PINs.',
        '',
        'Die Datei enthält Gesundheits-, Bank- und Lohndaten. Bitte verschlüsselt aufbewahren und nicht per E-Mail versenden.',
      ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** How large it will be: the documents make nearly all of it. */
export async function exportSize(db: DbClient, orgId: string): Promise<{ people: number; documents: number; bytes: number }> {
  const { rows } = await db.query<{ people: number; documents: number; bytes: number }>(
    `select (select count(*) from zt_users where org_id = $1)::int as people,
            ((select count(*) from zt_documents where org_id = $1) + (select count(*) from zt_files where org_id = $1 and deleted_at is null) + (select count(*) from zt_expenses where org_id = $1 and content is not null))::int as documents,
            ((select coalesce(sum(size_bytes), 0) from zt_documents where org_id = $1) + (select coalesce(sum(size_bytes), 0) from zt_files where org_id = $1 and deleted_at is null) + (select coalesce(sum(size_bytes), 0) from zt_expenses where org_id = $1))::float8 as bytes`,
    [orgId],
  );
  return rows[0];
}

/** Downloads of whole companies that are running here, and when they began. */
const running = new Map<string, number>();
const LIMITS = { atOnce: 2, forgottenAfter: 60 * 60_000 };
export function exportBusy(orgId: string): boolean {
  for (const [id, since] of running) if (since < Date.now() - LIMITS.forgottenAfter) running.delete(id);
  return running.has(orgId) || running.size >= LIMITS.atOnce;
}

/** The ZIP as a download. Ends with an error, not with a shorter file, when something goes wrong on the way. */
export function exportDownload(db: DbClient, scope: ExportScope, now = new Date()): Response {
  const key = scope.org.id;
  const since = now.getTime();
  if (!scope.person) running.set(key, since);
  const over = () => void (running.get(key) === since && running.delete(key));
  const zip = zipStream(parts(db, scope, now), now);
  let left = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const { value, done } = await zip.next();
        if (!done) return c.enqueue(value);
        over();
        c.close();
      } catch (e) {
        over();
        if (left) return;
        console.error('[export] stopped', e);
        c.error(e);
      }
    },
    async cancel() {
      left = true;
      over();
      await zip.return(undefined);
    },
  });
  const name = scope.person ? `Datenauskunft_${fileSafe(scope.person.name)}` : `Fairhours_${fileSafe(scope.org.name)}`;
  return new Response(body, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}_${now.toISOString().slice(0, 10)}.zip"`, 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
}
