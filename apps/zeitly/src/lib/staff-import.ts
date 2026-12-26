import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { parseDays, parseHours } from '@/domain/hours';
import { parseWorkDays } from '@/domain/work-days';
import { toISODate } from '@/domain/time';
import { DEFAULT_EMPLOYMENT, type Employment } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { parseHireDate } from './import-file';
import { inviteUntold } from './invite';
import { inTx } from './locks';
import { orgRules, type UserRow } from './org';
import { assertRoom } from './trial';
import { insertVacationBooking } from './vacation';

export const MAX_STAFF = 200;

export const STAFF_FIELDS = ['name', 'firstName', 'lastName', 'email', 'personnelNo', 'weeklyHours', 'workDays', 'startDate', 'vacationDays', 'vacationLeft', 'balance'] as const;
export type StaffField = (typeof STAFF_FIELDS)[number];
export type StaffColumns = Partial<Record<StaffField, number | null>>;

const cells = z.array(z.string().max(500)).max(100);
export const tableSchema = z.object({ headers: cells, rows: z.array(cells).min(1).max(MAX_STAFF, `Höchstens ${MAX_STAFF} Personen auf einmal. Bitte die Liste aufteilen.`) });
export const staffSchema = z.object({
  table: tableSchema,
  columns: z.object(Object.fromEntries(STAFF_FIELDS.map((f) => [f, z.number().int().min(0).nullable().optional()])) as Record<StaffField, z.ZodOptional<z.ZodNullable<z.ZodNumber>>>),
  /** Work days of those for whom the list names none: the same every week, or changing ones by the roster. */
  byRoster: z.boolean().optional(),
  workDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).transform((days) => [...new Set(days)].sort()).optional(),
  dryRun: z.boolean().default(true),
  /** Mail with the way to sign in; never sent unless asked for. */
  invite: z.boolean().default(false),
});

export interface StaffRow {
  row: number;
  state: 'new' | 'exists' | 'error';
  error?: string;
  /** What the problems are about, so that it can be corrected on the spot. */
  faults?: StaffField[];
  name: string;
  /** Empty: the person has no login and clocks at the shared tablet. */
  email: string;
  personnelNo: string | null;
  weeklyMinutes: number;
  workDays: number[];
  byRoster: boolean;
  startDate: string | null;
  vacationDays: number;
  /** Days left today, this year's entitlement included; null when the list says nothing. */
  vacationLeft: number | null;
  openingBalanceMinutes: number;
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const NEEDLES: Array<[StaffField, RegExp]> = [
  ['email', /e-?mail/],
  ['firstName', /vorname|first ?name/],
  ['lastName', /nachname|familienname|zuname|last ?name/],
  ['personnelNo', /pers.*n(r|ummer|o)\b|personalnummer|^pnr|^nr\.?$|^nummer$|(mitarbeiter|dienstnehmer)-?n(r|ummer)/],
  ['weeklyHours', /^(?!.*(urlaub|über|mehr|gut|plus|minus|saldo|lohn|satz)).*(wochenst|wo?std|stunden|\bstd\b|\bh\b|besch.*ausmaß)/],
  ['workDays', /^(?!.*urlaub).*(arbeitstage|wochentage|einsatztage|diensttage|^tage$)/],
  ['startDate', /eintritt|beginn|start|seit/],
  // what is left of last year only, or money, is neither the balance nor the yearly days
  ['vacationLeft', /^(?!.*(vorjahr|\bvj\b|alturlaub|anspruch|geld|entgelt)).*(rest.*urlaub|urlaub.*(rest|offen|saldo)|urlaubsstand|offen.*urlaub)/],
  ['vacationDays', /^(?!.*(vorjahr|\bvj\b|alturlaub|übertrag|rest|offen|saldo|geld|entgelt)).*urlaub/],
  ['balance', /^(?!.*urlaub).*(saldo|zeitkonto|übertrag|gutstunden|plusstunden)/],
  ['name', /name|mitarbeiter|person|dienstnehmer|arbeitnehmer|beschäftigte/],
];

const HOURS = /\d ?(h|std|stunden?)\b/i;
const filledCells = (row: string[]) => row.filter((c) => c.trim());
/** A list copied without its heading starts with a person: an address gives it away, a line without any known heading, or a number next to a single one ("Eva Startinger", 38,5). */
function headingsIn(row: string[]): number {
  const cells = filledCells(row).map((h) => h.trim());
  const found = cells.filter((h) => !HOURS.test(h) && NEEDLES.some(([, re]) => re.test(h.toLowerCase()))).length;
  return !cells.some((h) => EMAIL.test(h)) && found > (cells.some((h) => /^[+-]?\d[\d.,:/]*$/.test(h)) ? 1 : 0) ? found : 0;
}
const TOTAL = /^(zwischen|gesamt)?summe\b|^(ins)?gesamt\b|^total\b/i;

/** Headings and people of a list as it was pasted or read: without a title above, totals below and columns with nothing in them. */
export function staffTable(raw: string[][]): { headers: string[]; rows: string[][] } {
  // the first line, unless the headings come after a title
  const later = raw.slice(0, 10).findIndex((r, i) => i > 0 && filledCells(r).length > 1 && headingsIn(r) > (raw.slice(0, i).every((x) => filledCells(x).length < 2) ? 0 : 1));
  const at = later > 0 && !(filledCells(raw[0]).length > 1 && headingsIn(raw[0])) ? later : headingsIn(raw[0] ?? []) ? 0 : -1;
  const people = raw.slice(at + 1).filter((r) => filledCells(r).length && !TOTAL.test(filledCells(r)[0].trim()));
  const names = (at < 0 ? [] : raw[at]).map((h) => (/^Spalte \d+$/.test(h.trim()) ? '' : h.trim()));
  const width = Math.max(names.length, ...people.map((r) => r.length), 0);
  const used = Array.from({ length: width }, (_, i) => i).filter((i) => names[i] || people.some((r) => r[i]?.trim()));
  return { headers: used.map((c, i) => names[c] || `Spalte ${i + 1}`), rows: people.map((r) => used.map((c) => r[c] ?? '')) };
}

export function guessColumns(t: { headers: string[]; rows: string[][] }): StaffColumns {
  const out: StaffColumns = {};
  const taken = new Set<number>();
  const take = (field: StaffField, i: number) => {
    if (i < 0 || out[field] != null) return;
    out[field] = i;
    taken.add(i);
  };
  for (const [field, re] of NEEDLES) take(field, t.headers.findIndex((h, i) => !taken.has(i) && re.test(h.trim().toLowerCase())));
  take('email', t.headers.findIndex((_, i) => t.rows.some((r) => EMAIL.test((r[i] ?? '').trim()))));
  if (out.name == null && out.lastName == null) take('name', t.headers.findIndex((_, i) => !taken.has(i) && t.rows.every((r) => /\p{L}{2}/u.test(r[i] ?? ''))));
  if (out.firstName != null && out.lastName != null) out.name = null;
  // whatever the heading says, "20 Std" are hours and "Mo-Fr" are days
  const mostly = (i: number, fits: (cell: string) => boolean) => ((cells) => cells.length > 0 && cells.filter(fits).length * 2 >= cells.length)(t.rows.map((r) => filled(r[i])).filter(Boolean));
  if (out.workDays != null && !mostly(out.workDays, (c) => parseWorkDays(c) !== null)) {
    taken.delete(out.workDays);
    delete out.workDays;
  }
  take('weeklyHours', t.headers.findIndex((_, i) => !taken.has(i) && t.rows.some((r) => HOURS.test(r[i] ?? '')) && mostly(i, (c) => weekHours(c) !== null)));
  take('workDays', t.headers.findIndex((_, i) => !taken.has(i) && mostly(i, (c) => parseWorkDays(c) !== null)));
  return out;
}

const filled = (s: string | undefined) => (s && !/^[-–—\s]*$/.test(s) ? s.normalize('NFC').trim().replace(/\s+/g, ' ') : '');
/** Excel hands over 38.333333333 for a calculated cell. */
const short = (s: string) => (/^[+-]?\d+[.,]\d{3,}$/.test(s) ? String(Math.round(Number(s.replace(',', '.')) * 100) / 100) : s);

/** Hours of the week, also as "20 Std/Woche". */
function weekHours(s: string): number | null {
  const n = parseHours(s.replace(/ ?(?:\/|pro|je|p\.) ?w(?:o(?:che)?)?\.?$/i, ''));
  return n !== null && n <= 3600 ? n : null;
}
const MONTH_NAMES = ['jän|jan', 'feb', 'mär|mrz|maer', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez'];
/** Many lists only know the month: "März 2021" or "03/2021" is its first day. */
function hireDate(s: string): string | null {
  const m = /^(?:(\d{1,2})[./ ]|(\p{L}+)\.? )(\d{4})$/u.exec(s);
  const month = m && (m[1] ? Number(m[1]) : MONTH_NAMES.findIndex((re) => new RegExp(`^(?:${re})`, 'i').test(m[2])) + 1);
  return parseHireDate(m ? `1.${month}.${m[3]}` : s);
}

type Known = Pick<UserRow, 'id' | 'name' | 'email' | 'personnel_no' | 'active' | 'invited_at' | 'last_login_at'>;

function readRows(req: z.infer<typeof staffSchema>, known: Known[], defaults: Employment): StaffRow[] {
  const { columns, table } = req;
  const emails = new Set<string>();
  const unreachable = new Set<string>(); // people of the list without an address, by name and number
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const numbers = new Map(known.filter((u) => u.personnel_no).map((u) => [u.personnel_no!.toLowerCase(), u.name]));
  return table.rows.map((r, i): StaffRow => {
    const cell = (f: StaffField) => (columns[f] == null ? '' : filled(r[columns[f]!]));
    const whole = cell('name');
    const swapped = /^([^,]+), ([^,]+)$/.exec(whole); // "Huber, Anna"
    const full = [cell('firstName'), cell('lastName')].filter(Boolean).join(' ') || (swapped ? `${swapped[2]} ${swapped[1]}` : whole);
    // "Petra Meier 20 Std" in a single column
    const withHours = columns.weeklyHours == null ? /^(.*\p{L}\.?)[ ,(]+(\d{1,2}(?:[.,]\d{1,2})? ?(?:h|std|stunden?)\b[^)]*)\)?$/iu.exec(full) : null;
    const name = withHours ? withHours[1] : full;
    const email = cell('email').replace(/^mailto:/i, '').toLowerCase();
    const errors: string[] = [];
    const faults: StaffField[] = [];
    const wrong = (f: StaffField, message: string) => {
      errors.push(message);
      faults.push(f);
    };
    const read = <T>(f: StaffField, fallback: T, parse: (s: string) => T | null, message: string, text = cell(f)): T => {
      if (!text) return fallback;
      const value = parse(short(text));
      if (value === null) wrong(f, `${message} („${text}“)`);
      return value ?? fallback;
    };
    if (!name) wrong(columns.name == null ? 'lastName' : 'name', 'Name fehlt');
    else if (name.length > 120) wrong(columns.name == null ? 'lastName' : 'name', 'Name ist zu lang');
    if (email && (!EMAIL.test(email) || email.length > 200)) wrong('email', 'E-Mail ist ungültig');
    else if (emails.has(email)) wrong('email', 'E-Mail steht schon weiter oben in der Liste');
    const days = read<number[] | 'plan' | null>('workDays', null, parseWorkDays, 'Arbeitstage unklar, z. B. Mo–Fr oder Dienstplan');
    const byRoster = days === 'plan' || (days === null && defaults.targetMode === 'plan');
    const workDays = Array.isArray(days) ? days : defaults.workDays;
    const row: StaffRow = {
      row: i + 1,
      state: 'new',
      name,
      email,
      personnelNo: cell('personnelNo') || null,
      weeklyMinutes: read('weeklyHours', defaults.weeklyMinutes, weekHours, 'Wochenstunden unklar, z. B. 38,5', withHours?.[2]),
      workDays,
      byRoster,
      startDate: read<string | null>('startDate', null, hireDate, 'Eintritt unklar, z. B. 01.09.2020'),
      vacationDays: read('vacationDays', workDays.length * 5, (s) => ((n) => (n !== null && n >= 0 && n <= 60 ? n : null))(parseDays(s)), 'Urlaubstage unklar, 0 bis 60'),
      vacationLeft: read<number | null>('vacationLeft', null, (s) => ((n) => (n !== null && Math.abs(n) <= 400 ? n : null))(parseDays(s)), 'Resturlaub unklar, z. B. 12,5'),
      openingBalanceMinutes: read('balance', 0, (s) => ((n) => (n !== null && Math.abs(n) <= 60000 ? n : null))(parseHours(s, { signed: true })), 'Startsaldo unklar, z. B. 12,5 oder -3'),
    };
    if (email) emails.add(email);
    if (email && known.some((u) => u.email?.toLowerCase() === email)) return { ...row, state: 'exists' };
    // without an address the name decides, and the number where both have one
    const namesakes = known.filter((u) => same(u.name, name) && (!row.personnelNo || !u.personnel_no || same(u.personnel_no, row.personnelNo)));
    const sure = namesakes.find((u) => (row.personnelNo && u.personnel_no) || (u.active && !row.personnelNo && !u.personnel_no));
    const namesake = sure ?? namesakes[0];
    if (!email && sure) return { ...row, state: 'exists' };
    if (email && namesake && !namesake.email) errors.push(`${namesake.name} ist schon ohne E-Mail angelegt. Bitte die Adresse dort unter „Stammdaten“ eintragen`);
    if (!email && namesake) errors.push(`${namesake.name} gibt es schon (${[namesake.personnel_no ? `Nr. ${namesake.personnel_no}` : 'ohne Personalnummer', !namesake.active && 'deaktiviert'].filter(Boolean).join(', ')}). Ist es dieselbe Person, bitte dort ändern. Sonst bei beiden eine Personalnummer eintragen`);
    if (!email && name) {
      const key = `${name}|${row.personnelNo ?? ''}`.toLowerCase();
      if (unreachable.has(key)) wrong('personnelNo', 'Name steht schon weiter oben in der Liste. Sind es zwei Personen, bitte Personalnummern ergänzen');
      unreachable.add(key);
    }
    if (row.personnelNo) {
      if (row.personnelNo.length > 40) wrong('personnelNo', 'Personalnummer ist zu lang');
      const owner = numbers.get(row.personnelNo.toLowerCase());
      if (owner) wrong('personnelNo', `Personalnummer hat schon ${owner}`);
      else numbers.set(row.personnelNo.toLowerCase(), name);
    }
    return errors.length ? { ...row, state: 'error', error: errors.join('; '), faults: [...new Set(faults)] } : row;
  });
}

export interface StaffResult {
  dryRun: boolean;
  rows: StaffRow[];
  created: number;
  /** People of the list who can still get their first invitation: new ones, and earlier ones who have not had any. */
  invitable: number;
  invited: number;
  notSent: string[];
}

/** Creates the people of a list as employees with the company's usual working time, or shows what would be created. */
export async function importStaff(db: DbClient, s: Session, actor: AuditActor, req: z.infer<typeof staffSchema>): Promise<StaffResult> {
  if (req.columns.name == null && req.columns.lastName == null) throw new ApiError(400, 'Bitte die Spalte für den Namen auswählen.');
  const rules = orgRules(s.org);
  const defaults: Employment = { ...DEFAULT_EMPLOYMENT, weeklyMinutes: rules.normalWeeklyMinutes, workDays: req.workDays ?? rules.defaultWorkDays, ...((req.byRoster ?? rules.defaultByRoster) ? { targetMode: 'plan' as const } : {}) };
  const today = toISODate(new Date(), s.org.time_zone);
  const people = async (c: DbClient) => (await c.query<Known>(`select id, name, email, personnel_no, active, invited_at, last_login_at from zt_users where org_id = $1`, [s.org.id])).rows;
  const untold = (known: Known[], rows: StaffRow[]) => known.filter((u) => u.active && u.email && !u.invited_at && !u.last_login_at && rows.some((r) => r.state !== 'error' && r.email === u.email!.toLowerCase()));
  if (req.dryRun) {
    const known = await people(db);
    const rows = readRows(req, known, defaults);
    await assertRoom(db, s.org, rows.filter((r) => r.state === 'new').length);
    return { dryRun: true, rows, created: 0, invitable: rows.filter((r) => r.state === 'new' && r.email).length + untold(known, rows).length, invited: 0, notSent: [] };
  }
  const { rows, created } = await inTx(db, async (c) => {
    // two saves of the same list at the same time: the second one finds everybody there
    await c.query(`select id from zt_orgs where id = $1 for update`, [s.org.id]);
    const list = readRows(req, await people(c), defaults);
    await assertRoom(c, s.org, list.filter((r) => r.state === 'new').length);
    let n = 0;
    for (const r of list.filter((x) => x.state === 'new')) {
      // the hire date may lie years back, and without one it stays open instead of looking like a new hire; the account starts now with the balance of the list
      const employment: Employment = { ...defaults, weeklyMinutes: r.weeklyMinutes, workDays: r.workDays, targetMode: r.byRoster ? 'plan' : undefined, vacationDaysPerYear: r.vacationDays, openingBalanceMinutes: r.openingBalanceMinutes, startDate: r.startDate ?? undefined, trackingStart: today };
      const { rows: user } = await c.query<UserRow>(`insert into zt_users (org_id, email, name, role, personnel_no, employment) values ($1,$2,$3,'employee',$4,$5) returning *`, [s.org.id, r.email || null, r.name, r.personnelNo, JSON.stringify(employment)]);
      await audit(c, actor, s.org.id, 'user.create', 'user', user[0].id, null, { ...user[0], source: 'list' });
      if (r.vacationLeft !== null) await insertVacationBooking(c, actor, s.org.id, { userId: user[0].id, kind: 'start', date: `${(r.startDate && r.startDate > today ? r.startDate : today).slice(0, 7)}-01`, days: r.vacationLeft, note: 'aus der Mitarbeiterliste' });
      n++;
    }
    return { rows: list, created: n };
  });
  const waiting = untold(await people(db), rows);
  const sent = req.invite && waiting.length ? await inviteUntold(db, s.org, s.user.name, waiting.map((u) => u.id)) : { invited: [], notSent: [] };
  return { dryRun: false, rows, created, invitable: waiting.length - sent.invited.length, invited: sent.invited.length, notSent: sent.notSent };
}
