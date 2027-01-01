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

/** In the order in which they are looked for: "Stunden/Monat" is no price of the month, and "Kundennummer" no customer. */
const HEADS: Array<[Column, RegExp]> = [
  ['plannedMinutes', /^(soll|plan|kalkulierte|vereinbarte)?[- ]?(stunden|std\.?|h)( ?(\/|pro|je|im|p\.) ?(monat|mo\.?|m))?$|^monatsstunden$|^stunden(soll|ausmaß)$/],
  ['rate', /stunden(satz|preis)|(€|eur|euro|preis|satz) ?(\/|pro|je) ?(h|std\.?|stunde)$/],
  ['monthlyPrice', /pauschale|monats(preis|betrag|entgelt)|(€|eur|euro|preis|betrag|entgelt) ?(\/|pro|je|im) ?monat/],
  ['costCenter', /^(kostenstelle|kst)/],
  ['code', /^(kürzel|code|nr\.?|nummer|(objekt|projekt|auftrags?)[- ]?(nr\.?|nummer|kürzel|code))$/],
  ['customer', /^(kunde|kundin|kundenname|auftraggeber(?:in)?|firma|hausverwaltung)$/],
  ['name', /^(name|objekt|projekt|bezeichnung|objektname|projektname|baustelle|einsatzort|standort|auftrag)$/],
];
const columnsOf = (row: string[]): Partial<Record<Column, number>> => {
  const out: Partial<Record<Column, number>> = {};
  row.forEach((h, i) => {
    const found = HEADS.find(([c, re]) => out[c] === undefined && re.test(h.toLowerCase().trim()));
    if (found) out[found[0]] = i;
  });
  return out;
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** A short name from the first word, for a list that has none. */
function codeFor(name: string, taken: Set<string>): string {
  const word = name.toUpperCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)[0]?.slice(0, 20) || 'PROJEKT';
  for (let n = 1; ; n++) if (!taken.has(n === 1 ? word : `${word}-${n}`)) return n === 1 ? word : `${word}-${n}`;
}

function read(text: string, known: Array<Pick<ProjectRow, 'code' | 'name' | 'customer'>>): ListedProject[] {
  const all = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  let at = columnsOf(all[0] ?? []);
  const headed = Object.keys(at).length > 0;
  if (!headed && all.every((r) => r.length === 1)) at = { name: 0 };
  if (at.name === undefined) throw new ApiError(400, 'Keine Spalte mit dem Namen gefunden. Bitte die Überschriften mitkopieren, z. B. Name, Kunde, Stunden pro Monat, Pauschale.');
  const lines = headed ? all.slice(1) : all;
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
      if (!t || /^[-–—]+$/.test(t)) return null;
      const n = parse(t);
      if (n === null || n > most) message ??= `${label} unklar („${t}“)`;
      return n;
    };
    const name = cell('name');
    const customer = cell('customer') || null;
    if (!name) message = 'Name fehlt';
    else if (name.length > 120 || (customer ?? '').length > 120) message = 'Name ist zu lang';
    else if (given[i].length > 30 || cell('costCenter').length > 40) message = 'Kürzel oder Kostenstelle ist zu lang';
    const euro = (t: string) => parseEuro(t.replace(/ ?(\/|pro|je) ?(h|std\.?|stunde|monat)$/i, ''));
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
    const owner = given[i] ? known.find((p) => p.code === given[i]) : known.find(alike);
    if (given[i] ? before.some((p) => p.code === given[i]) : before.some(alike)) message ??= given[i] ? 'Kürzel steht schon weiter oben in der Liste' : 'Steht schon weiter oben in der Liste';
    else if (owner && name && !same(owner.name, name)) message ??= `Das Kürzel gehört schon zu „${owner.name}“`;
    taken.add(row.code);
    if (message) Object.assign(row, { state: 'problem', message });
    else if (owner) Object.assign(row, { state: 'exists', code: owner.code });
    before.push(row);
  });
  return before;
}

/** What is there already and what is unclear stays as it is; the rest is created together. */
export async function importProjects(db: DbClient, s: Session, actor: AuditActor, text: string, dryRun: boolean): Promise<{ rows: ListedProject[]; created: number }> {
  return inTx(db, async (c) => {
    // two clicks on the same list wait for each other
    if (!dryRun) await c.query(`select 1 from zt_orgs where id = $1 for update`, [s.org.id]);
    const { rows: known } = await c.query<ProjectRow>(`select code, name, customer from zt_projects where org_id = $1`, [s.org.id]);
    const rows = read(text, known);
    const fresh = dryRun ? [] : rows.filter((r) => r.state === 'new');
    for (const p of fresh) {
      const { rows: made } = await c.query<ProjectRow>(`insert into zt_projects (org_id, code, name, customer, cost_center, billable, hourly_rate, monthly_price, planned_minutes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`, [s.org.id, p.code, p.name, p.customer, p.costCenter, p.rate !== null || p.monthlyPrice !== null, p.rate, p.monthlyPrice, p.plannedMinutes]);
      await audit(c, actor, s.org.id, 'project.create', 'project', made[0].id, null, made[0]);
    }
    return { rows, created: fresh.length };
  });
}
