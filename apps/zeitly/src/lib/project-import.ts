import 'server-only';
import type { DbClient } from '@/db/client';
import { parseEuro } from '@/domain/costs';
import { parseHours } from '@/domain/hours';
import { parseCsv } from '@/domain/read-text';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { inTx } from './locks';
import type { ProjectRow } from './repo';
import { isTotal, short } from './staff-import';

export const MAX_PROJECTS = 300;

export interface ListedProject {
  /** Line of the list, without headings. */
  row: number;
  state: 'new' | 'exists' | 'problem';
  message?: string;
  code: string;
  name: string;
  customer: string | null;
  costCenter: string | null;
  rate: number | null;
  monthlyPrice: number | null;
  plannedMinutes: number | null;
}
type Column = 'code' | 'name' | 'customer' | 'costCenter' | 'rate' | 'monthlyPrice' | 'plannedMinutes';

const PER_MONTH = /(?:\/|pro|je|im|p\.)? ?(?:monat(?:lich|s)?|mon\.?|mo\.?|mtl\.?)$|^monats(?=\p{L})/u;
const PER_HOUR = /(?:\/|pro|je|p\.) ?(?:stunde|std\.?|h)$/;
/** Of another time, for something else or with the tax in it: no price of the month and no rate either. */
const OTHER = /jahr|jährl|quartal|woche|wöch|täglich|(\/|pro|je) ?tag|einsatz|material|fahrt|brutto|inkl|mwst|\bust\b|steuer|alt(?!\p{L})|bisher/u;
/** What a heading stands for, null when that is not certain: such a column is named and left out. */
function columnOf(heading: string): Column | null {
  const h = heading.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/^(kostenstelle|kst)/.test(h)) return 'costCenter';
  if (/^(kürzel|code|id|nr\.?|nummer|(obj(ekt|\.)?|proj(ekt|\.)?|auftrags?)[- ]*(nr\.?|nummer|kürzel|code|id))$/.test(h)) return 'code';
  if (/^(kunde|kundin|kundenname|auftraggeber(in)?|firma|hausverwaltung)$/.test(h)) return 'customer';
  if (/^(name|objekte?|projekte?|bezeichnung|(objekt|projekt)(name|bezeichnung)|baustelle|einsatzort|standort|auftrag)$/.test(h)) return 'name';
  if (OTHER.test(h)) return null;
  const plain = h.replace(/[()[\]]|\b(netto|in|eur|euro)\b|€/g, ' ').replace(/\s+/g, ' ').trim();
  const money = plain !== h;
  if (/^(stunden(verrechnungs)?(satz|preis)|verrechnungssatz)( ?\/ ?(h|std\.?))?$/.test(plain)) return 'rate';
  if (PER_HOUR.test(plain) && /^(preis|satz|betrag)?$/.test(plain.replace(PER_HOUR, '').trim())) return 'rate';
  const monthly = PER_MONTH.test(plain);
  const what = plain.replace(PER_MONTH, '').trim();
  if (!money && /^(soll|plan|kalk\.?|kalkulierte|vereinbarte|geplante)?[- ]?(stunden|std\.?|h)(soll|ausmaß)?$/.test(what)) return 'plannedMinutes';
  return what === 'pauschale' || (monthly && (/^(preis|betrag|entgelt)$/.test(what) || (money && !what))) ? 'monthlyPrice' : null;
}

interface List {
  at: Partial<Record<Column, number>>;
  lines: string[][];
  /** Headings of columns with something in them that nobody reads. */
  unused: string[];
}
/** Lines and columns of the list; totals below it are no projects. */
function table(text: string): List {
  const all = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  const at: List['at'] = {};
  const heads = (all[0] ?? []).map((h) => h.replace(/\s+/g, ' ').trim());
  heads.forEach((h, i) => {
    const c = columnOf(h);
    if (c && at[c] === undefined) at[c] = i;
  });
  const headed = Object.keys(at).length > 0;
  // names one below the other, which may have a comma in them
  if (!headed && !/[;\t]/.test(text)) return { at: { name: 0 }, lines: text.split(/\r?\n/).flatMap((l) => (l.trim() ? [[l.trim()]] : [])), unused: [] };
  const filled = (i: number) => all.slice(1).flatMap((r) => ((r[i] ?? '').trim() ? [(r[i] ?? '').trim()] : []));
  // a number under "Projekt" beside a column with the name
  const named = heads.findIndex((h, i) => i !== at.name && /^(name|bezeichnung|(objekt|projekt)(name|bezeichnung))$/i.test(h));
  if (at.code === undefined && at.name !== undefined && named >= 0 && filled(at.name).length && filled(at.name).every((c) => /^\p{L}{0,4}[-/. ]?\d[\d\p{L}./-]*$/u.test(c))) Object.assign(at, { code: at.name, name: named });
  if (heads.length === 1 && at.name === 0) return { at, lines: text.split(/\r?\n/).flatMap((l) => (l.trim() ? [[l.trim()]] : [])).slice(1), unused: [] };
  const total = (r: string[]) => ((cells) => isTotal(cells[0]) && cells.slice(1).every((c) => /\d/.test(c)))(r.map((c) => c.trim()).filter(Boolean));
  return { at, lines: all.slice(headed ? 1 : 0).filter((r) => !total(r)), unused: heads.filter((h, i) => h && !Object.values(at).includes(i) && filled(i).length > 0) };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** A short name from the first word, for a list that has none. */
function codeFor(name: string, taken: Set<string>): string {
  const word = name.toUpperCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)[0]?.slice(0, 20) || 'PROJEKT';
  for (let n = 1; ; n++) if (!taken.has(n === 1 ? word : `${word}-${n}`)) return n === 1 ? word : `${word}-${n}`;
}

/** Something in the list is not what the project has. */
const differs = (row: ListedProject, p: Known): boolean =>
  ([[row.rate, p.hourly_rate], [row.monthlyPrice, p.monthly_price], [row.plannedMinutes, p.planned_minutes]] as const).some(([now, was]) => now !== null && now !== (was === null ? null : Number(was)));

type Known = Pick<ProjectRow, 'code' | 'name' | 'customer'> & { hourly_rate: string | null; monthly_price: string | null; planned_minutes: number | null };
function read({ at, lines }: List, known: Known[]): ListedProject[] {
  if (at.name === undefined) throw new ApiError(400, 'Keine Spalte mit dem Namen gefunden. Bitte die Überschriften mitkopieren, z. B. Name, Kunde, Stunden pro Monat, Pauschale.');
  if (!lines.length) throw new ApiError(400, 'Unter den Überschriften steht nichts.');
  if (lines.length > MAX_PROJECTS) throw new ApiError(400, `Höchstens ${MAX_PROJECTS} Projekte auf einmal. Bitte die Liste aufteilen.`);
  const given = lines.map((r) => (at.code === undefined ? '' : (r[at.code] ?? '').trim().toUpperCase()));
  const taken = new Set([...known.map((p) => p.code), ...given.filter(Boolean)]);
  const before: ListedProject[] = [];
  lines.forEach((r, i) => {
    const cell = (c: Column) => (at[c] === undefined ? '' : (r[at[c]!] ?? '').trim());
    let message: string | undefined;
    const number = (c: Column, parse: (t: string) => number | null, label: string, most: number) => {
      const t = cell(c);
      // Excel writes nothing at all as "-   €"
      if (!t || /^[-–—\s€]+$/.test(t)) return null;
      const n = parse(short(t));
      if (n === null || n > most) message ??= `${label} unklar („${t}“)`;
      return n || null;
    };
    const name = cell('name');
    const customer = cell('customer') || null;
    if (!name) message = 'Name fehlt';
    else if (name.length > 120 || (customer ?? '').length > 120) message = 'Name ist zu lang';
    else if (given[i].length > 30 || cell('costCenter').length > 40) message = 'Kürzel oder Kostenstelle ist zu lang';
    const euro = (t: string) => parseEuro(t.replace(/ ?(\/|pro|je) ?(h|std\.?|stunde|monat)$/i, '').replace(/,[-–—]+(?=\s*(€|eur|euro)?$)/i, ''));
    const row: ListedProject = {
      row: i + 1,
      state: 'new',
      code: given[i] || codeFor(name, taken),
      name,
      customer,
      costCenter: cell('costCenter') || null,
      plannedMinutes: number('plannedMinutes', parseHours, 'Stunden pro Monat', 600_000),
      monthlyPrice: number('monthlyPrice', euro, 'Pauschale', 999_999),
      rate: number('rate', euro, 'Stundensatz', 9999),
    };
    if (row.rate !== null && row.monthlyPrice !== null) message ??= 'Entweder Stundensatz oder Pauschale, nicht beides';
    const alike = (p: Pick<ProjectRow, 'name' | 'customer'>) => same(p.name, name) && same(p.customer ?? '', customer ?? '');
    const twin = known.find(alike);
    const owner = given[i] ? known.find((p) => p.code === given[i]) : twin;
    if (given[i] ? before.some((p) => p.code === given[i]) : before.some(alike)) message ??= given[i] ? 'Kürzel steht schon weiter oben in der Liste' : 'Steht schon weiter oben in der Liste';
    else if (owner && name && !same(owner.name, name)) message ??= `Das Kürzel gehört schon zu „${owner.name}“`;
    else if (!owner && twin) message ??= `Gibt es schon als „${twin.code}“`;
    taken.add(row.code);
    if (message) Object.assign(row, { state: 'problem', message });
    else if (owner) Object.assign(row, { state: 'exists', code: owner.code, message: differs(row, owner) ? 'Bleibt, wie es ist. Preis oder Stunden sind dort anders, das änderst du beim Projekt selbst.' : 'Bleibt, wie es ist' });
    before.push(row);
  });
  return before;
}

/** What is there already and what is unclear stays as it is; the rest is created together. */
export async function importProjects(db: DbClient, s: Session, actor: AuditActor, text: string, dryRun: boolean): Promise<{ rows: ListedProject[]; created: number; unused: string[] }> {
  return inTx(db, async (c) => {
    // two clicks on the same list wait for each other
    if (!dryRun) await c.query(`select 1 from zt_orgs where id = $1 for update`, [s.org.id]);
    const { rows: known } = await c.query<Known>(`select code, name, customer, hourly_rate, monthly_price, planned_minutes from zt_projects where org_id = $1`, [s.org.id]);
    const list = table(text);
    const rows = read(list, known);
    const fresh = dryRun ? [] : rows.filter((r) => r.state === 'new');
    for (const p of fresh) {
      const { rows: made } = await c.query<ProjectRow>(`insert into zt_projects (org_id, code, name, customer, cost_center, billable, hourly_rate, monthly_price, planned_minutes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`, [s.org.id, p.code, p.name, p.customer, p.costCenter, p.rate !== null || p.monthlyPrice !== null, p.rate, p.monthlyPrice, p.plannedMinutes]);
      await audit(c, actor, s.org.id, 'project.create', 'project', made[0].id, null, made[0]);
    }
    return { rows, created: fresh.length, unused: list.unused };
  });
}
