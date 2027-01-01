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
import { short } from './staff-import';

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
  fixedPrice: number | null;
  budgetMinutes: number | null;
  priorMinutes: number | null;
}
type Column = 'code' | 'name' | 'customer' | 'costCenter' | 'rate' | 'monthlyPrice' | 'plannedMinutes' | 'fixedPrice' | 'budgetMinutes' | 'priorMinutes';

const PER_MONTH = /(?:(?:\/|pro|je|im|p\.)? ?(?:monat(?:lich|s)?|mon\.?|mo\.?|mtl\.?)|p\. ?m\.?)$|^monats(?=\p{L})|^(?:monatliche[rs]?|mtl\.?) /u;
const PER_HOUR = /(?:\/|pro|je|p\.) ?(?:stunde|std\.?|h)$/;
/** Without the tax, which is how the prices are kept here. */
const NET = /(?:exkl|excl|zzgl|ohne|plus)\.? ?(?:\d+ ?% ?)?(?:ges(?:etzl)?\p{L}*\.? )?(?:ust|mwst|umsatzsteuer|mehrwertsteuer|steuern?)(?!\p{L})\.?|netto-?/gu;
/** Of another time, for something else or with the tax in it: no price of the month and no rate either. */
const OTHER = /jahr|jährl|quartal|woche|wöch|täglich|(\/|pro|je) ?tag|einsatz|material|fahrt|brutto|inkl|mwst|\bust\b|steuer|alt(?!\p{L})|bisher/u;
/** What the customer pays for the whole project. */
const FEE = /^((gesamt|pauschal|fix)?honorar(summe)?|(auftrags|honorar)(summe|wert)|fest-?preis|fix-?preis|pauschal(preis|summe))$/;
/** Hours that were spent before the list was made. */
const PRIOR = /^(ist|bisherige|verbrauchte|geleistete|gebuchte)[- ]?(stunden|std\.?|h)$|^(stunden|std\.?|h) (bisher|verbraucht|geleistet|ist)$|^(bisher|bereits) ?(geleistet|verbraucht|gebucht)?( (stunden|std\.?|h))$/;
const EXTRA_WORK = /^regie/i;
const clean = (heading: string) => heading.replace(/\s+/g, ' ').trim();
/** What a heading stands for, null when that is not certain: such a column is named and left out. */
function columnOf(heading: string): Column | null {
  const h = clean(heading).toLowerCase().replace(/ ?:$/, '');
  if (/^(kostenstelle|kst)/.test(h)) return 'costCenter';
  if (/^(kürzel|code|id|nr\.?|nummer|(obj(ekt|\.)?|proj(ekt|\.)?|auftrags?)[- ]*(nr\.?|nummer|kürzel|code|id))$/.test(h)) return 'code';
  if (/^(kunde|kundin|kundenname|auftraggeber(in)?|firma|hausverwaltung)$/.test(h)) return 'customer';
  if (/^(name|objekte?|projekte?|bezeichnung|(objekt|projekt)(name|bezeichnung)|baustelle|einsatzort|standort|auftrag)$/.test(h)) return 'name';
  const plain = clean(h.replace(NET, ' ').replace(/[()[\]]|\b(in|eur|euro)\b|€/g, ' '));
  if (PRIOR.test(plain)) return 'priorMinutes';
  if (OTHER.test(plain)) return null;
  if (FEE.test(plain)) return 'fixedPrice';
  if (/^((stunden|std\.?|h)[- ]?budget|budget[- ]?(stunden|std\.?|h)|budget in (stunden|std\.?|h))$/.test(plain)) return 'budgetMinutes';
  const money = plain !== h;
  if (/^(regie-?)?(stunden(verrechnungs)?(satz|preis)|verrechnungssatz)( ?\/ ?(h|std\.?))?$/.test(plain)) return 'rate';
  if (PER_HOUR.test(plain) && /^(preis|satz|betrag)?$/.test(plain.replace(PER_HOUR, '').trim())) return 'rate';
  const monthly = PER_MONTH.test(plain);
  // "/M" could also be a metre, but not of hours and not of a fixed price
  const what = plain.replace(PER_MONTH, '').replace(/ ?\/ ?m$/, '').trim();
  if (!money && /^(soll|plan|kalk\.?|kalkulierte|vereinbarte|geplante)?[- ]?(stunden|std\.?|h)(soll|ausmaß)?$/.test(what)) return 'plannedMinutes';
  return what === 'pauschale' || (monthly && (/^(preis|betrag|entgelt)$/.test(what) || (money && !what))) ? 'monthlyPrice' : null;
}

/** Always a total, whatever follows: "Summe Linz", "Stunden gesamt". */
const SUM = /^(?:(?:(?:zwischen|gesamt|end)?summen?|gesamt(?:betrag|stunden|preis|kosten|ergebnis))(?!\p{L})|(?:stunden|pauschalen?) gesamt\b|(?:durchschnitt|anzahl|ø)[\s:]*$|[σ∑])/iu;
const SUM_WORDS = 'netto|brutto|€|eur|euro|stunden|std\\.?|h|betrag|preis|pauschalen?|pro|je|im|\\/|monat|monatlich|mtl\\.?|jahr|alle|aller|objekte?n?|projekte?n?|kunden?|[\\d.,:]+';
/** "Total netto", "Gesamt 12 Objekte:", but not the customer "Total Tankstelle". */
const TOTAL = new RegExp(`^(?:(?:ins)?gesamt|total)(?:[\\s:]+(?:${SUM_WORDS}))*[\\s:]*$`, 'iu');
/** "Gesamt Linz" with nothing but numbers beside it, unless it is the name of a company. */
const GROUP = /^(?:ins)?gesamt(?!\p{L})(?!.*(?<!\p{L})(?:gmbh|gesmbh|kg|keg|og|ag|eg|e\.? ?u\.?|immobilien\p{L}*|verein)(?!\p{L}))/iu;
const AMOUNT = /^(?:€|eur|euro|ca\.?|netto|\s)*[+–—-]?\d[\d.,:'\s]*[–—-]*(?:\s*(?:€|eur|euro|h|std\.?|stunden|\/|pro|je|im|monat|mtl\.?|monatlich|netto|brutto|objekte?|projekte?|kunden?|%))*$/i;
/** A line that adds up the others: nothing but numbers beside it. */
const sumOf = (r: string[]): string | null => {
  const [label, ...beside] = r.map(clean).filter((c) => c && !/^[-–—\s€]+$/.test(c));
  if (!label) return null;
  const sure = SUM.test(label) ? beside.every((c) => /\d/.test(c)) : beside.every((c) => AMOUNT.test(c)) && (TOTAL.test(label) || (beside.length > 0 && GROUP.test(label)));
  return sure ? label : null;
};

interface List {
  at: Partial<Record<Column, number>>;
  lines: string[][];
  /** Headings of columns with something in them that nobody reads. */
  unused: string[];
  /** Totals, which are no projects. */
  skipped: string[];
}
function columnsOf(heads: string[]): List['at'] {
  const at: List['at'] = {};
  const extra: number[] = [];
  heads.forEach((h, i) => {
    const c = columnOf(h);
    if (c === 'rate' && EXTRA_WORK.test(h.trim())) extra.push(i);
    else if (c && at[c] === undefined) at[c] = i;
  });
  // next to a fee for all of it the hours are for all of it as well, unless they say otherwise
  if (at.fixedPrice !== undefined && at.monthlyPrice === undefined && at.plannedMinutes !== undefined && at.budgetMinutes === undefined && !PER_MONTH.test(clean(heads[at.plannedMinutes]).toLowerCase().replace(/[()]/g, ''))) {
    at.budgetMinutes = at.plannedMinutes;
    delete at.plannedMinutes;
  }
  // where the month is paid, the hours worked are those of a month
  if (at.monthlyPrice !== undefined) delete at.priorMinutes;
  // what extra work costs is the rate only where there is no other price
  if (extra.length && at.rate === undefined && at.monthlyPrice === undefined) at.rate = extra[0];
  return at;
}
/** Lines and columns of the list, without a title above it and the totals below. */
function table(text: string): List {
  const rowsOf = (sep?: string) => parseCsv(text, sep).filter((r) => r.some((c) => c.trim()));
  let all = rowsOf();
  // a title has one cell, or says what the list is and of when
  const title = (r: string[]) => r.filter((c) => c.trim()).length < 2 || /(?<!\p{L})(stand|seite|liste|datum|20\d\d)(?!\p{L})/iu.test(r.join(' '));
  let top = 0;
  let at = columnsOf(all[0] ?? []);
  for (let i = 1; i < Math.min(6, all.length) && Object.keys(at).length < 2 && title(all[i - 1]); i++) {
    const here = columnsOf(all[i]);
    if (here.name !== undefined && Object.keys(here).length > 1) [top, at] = [i, here];
  }
  const size = Object.keys(at).length;
  // names one below the other, which may have a comma in them
  if (size < 2 && !/[;\t]/.test(text.replace(/"[^"]*"/g, '')) && !(size && all[0].length > 1 && !/, /.test(text.split(/\r?\n/).find((l) => l.trim())!))) {
    all = rowsOf('\t');
    at = { name: 0 };
    if (!all.length || columnOf(all[0][0]) !== 'name') top = -1;
  } else if (!size) top = -1;
  const heads = top < 0 ? [] : all[top].map(clean);
  const skipped: string[] = [];
  const lines = all.slice(top + 1).filter((r) => {
    const sum = sumOf(r);
    if (sum) skipped.push(sum);
    return !sum;
  });
  const filled = (i: number) => lines.flatMap((r) => ((r[i] ?? '').trim() ? [(r[i] ?? '').trim()] : []));
  const numbered = at.name !== undefined && at.code === undefined && filled(at.name).length > 0 && filled(at.name).every((c) => /^\p{L}{0,4}[-/. ]?\d[\d\p{L}./-]*$/u.test(c));
  // a number under "Projekt" beside a column with the name
  const named = heads.findIndex((h, i) => i !== at.name && /^(name|bezeichnung|(objekt|projekt)(name|bezeichnung))$/i.test(h));
  if (numbered && named >= 0) at = { ...at, code: at.name, name: named };
  // only a title, and numbers below it: the headings were not copied
  else if (heads.filter(Boolean).length === 1 && at.name !== undefined && filled(at.name).every((c) => /^\d+$/.test(c)) && lines.some((r) => r.filter((c) => c.trim()).length > 1)) at = {};
  return { at, lines, skipped, unused: heads.filter((h, i) => h && !Object.values(at).includes(i) && filled(i).length > 0) };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** A short name from the first word, for a list that has none. */
function codeFor(name: string, taken: Set<string>): string {
  const word = name.toUpperCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)[0]?.slice(0, 20) || 'PROJEKT';
  for (let n = 1; ; n++) if (!taken.has(n === 1 ? word : `${word}-${n}`)) return n === 1 ? word : `${word}-${n}`;
}

/** Something in the list is not what the project has. */
const differs = (row: ListedProject, p: Known): boolean =>
  ([[row.rate, p.hourly_rate], [row.monthlyPrice, p.monthly_price], [row.plannedMinutes, p.planned_minutes], [row.fixedPrice, p.fixed_price], [row.budgetMinutes, p.budget_minutes]] as const).some(([now, was]) => now !== null && now !== (was === null ? null : Number(was)));

type Known = Pick<ProjectRow, 'code' | 'name' | 'customer'> & { hourly_rate: string | null; monthly_price: string | null; planned_minutes: number | null; fixed_price: string | null; budget_minutes: number | null };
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
      const n = parse(t);
      if (n === null || n > most) message ??= `${label} unklar („${t}“)`;
      return n || null;
    };
    const name = clean(cell('name'));
    const customer = cell('customer') || null;
    if (!name) message = 'Name fehlt';
    else if (name.length > 120 || (customer ?? '').length > 120) message = 'Name ist zu lang';
    else if (given[i].length > 30 || cell('costCenter').length > 40) message = 'Kürzel oder Kostenstelle ist zu lang';
    const euro = (x: string) => {
      const t = x.replace(/ ?(\/|pro|je) ?(h|std\.?|stunde|monat)$/i, '').replace(/,[-–—]+(?=\s*(€|eur|euro)?$)/i, '');
      // "1.500" first, as a formula in Excel may leave any number of digits
      return parseEuro(t) ?? parseEuro(short(t));
    };
    // 1.25 € a month is none, and 1.200 hours could be either
    const price = (t: string) => (/^\d{1,3}(,\d{3})+( ?€)?$|^\d{3}\.\d{3}$/.test(t) ? null : euro(t));
    const rate = (t: string) => (/^\d{1,3}\.\d{3}$/.test(t) ? null : euro(t));
    // for a whole project 148.000 € and 1.200 hours are nothing unusual
    const whole = (t: string) => t.replace(/^\d{1,3}(\.\d{3})+(?![\d.])/, (x) => x.replace(/\./g, ''));
    const fee = (t: string) => (/^\d{1,3}(,\d{3})+( ?€)?$/.test(t) ? null : euro(whole(t)));
    const all = (t: string) => parseHours(short(whole(t.replace(/ ?(h|std\.?|stunden)$/i, ''))));
    const hours = (t: string) => (/^\d{1,3}\.\d{3}$/.test(t) ? null : parseHours(short(t)));
    const row: ListedProject = {
      row: i + 1,
      state: 'new',
      code: given[i] || codeFor(name, taken),
      name,
      customer,
      costCenter: cell('costCenter') || null,
      plannedMinutes: number('plannedMinutes', hours, 'Stunden pro Monat', 600_000),
      monthlyPrice: number('monthlyPrice', price, 'Pauschale', 999_999),
      rate: number('rate', rate, 'Stundensatz', 9999),
      fixedPrice: number('fixedPrice', fee, 'Honorar', 99_999_999),
      budgetMinutes: number('budgetMinutes', all, 'Stundenbudget', 60_000_000),
      priorMinutes: number('priorMinutes', all, 'Bisherige Stunden', 60_000_000),
    };
    if ([row.rate, row.monthlyPrice, row.fixedPrice].filter((x) => x !== null).length > 1) message ??= row.fixedPrice === null ? 'Entweder Stundensatz oder Pauschale, nicht beides' : 'Entweder Honorar für das ganze Projekt oder ein anderer Preis, nicht beides';
    const alike = (p: Pick<ProjectRow, 'name' | 'customer'>) => same(clean(p.name), name) && same(clean(p.customer ?? ''), clean(customer ?? ''));
    const twin = known.find(alike);
    const owner = given[i] ? known.find((p) => p.code === given[i]) : twin;
    if (given[i] ? before.some((p) => p.code === given[i]) : before.some(alike)) message ??= given[i] ? 'Kürzel steht schon weiter oben in der Liste' : 'Steht schon weiter oben in der Liste';
    else if (owner && name && !same(clean(owner.name), name)) message ??= `Das Kürzel gehört schon zu „${owner.name}“`;
    else if (!owner && twin) message ??= `Gibt es schon als „${twin.code}“`;
    taken.add(row.code);
    if (message) Object.assign(row, { state: 'problem', message });
    else if (owner) Object.assign(row, { state: 'exists', code: owner.code, message: differs(row, owner) ? 'Bleibt, wie es ist. Preis oder Stunden sind dort anders, das änderst du beim Projekt selbst.' : 'Bleibt, wie es ist' });
    before.push(row);
  });
  return before;
}

/** What is there already and what is unclear stays as it is; the rest is created together. */
export async function importProjects(db: DbClient, s: Session, actor: AuditActor, text: string, dryRun: boolean): Promise<{ rows: ListedProject[]; created: number; unused: string[]; skipped: string[] }> {
  return inTx(db, async (c) => {
    // two clicks on the same list wait for each other
    if (!dryRun) await c.query(`select 1 from zt_orgs where id = $1 for update`, [s.org.id]);
    const { rows: known } = await c.query<Known>(`select code, name, customer, hourly_rate, monthly_price, planned_minutes, fixed_price, budget_minutes from zt_projects where org_id = $1`, [s.org.id]);
    const list = table(text);
    const rows = read(list, known);
    const fresh = dryRun ? [] : rows.filter((r) => r.state === 'new');
    for (const p of fresh) {
      const { rows: made } = await c.query<ProjectRow>(`insert into zt_projects (org_id, code, name, customer, cost_center, billable, hourly_rate, monthly_price, planned_minutes, fixed_price, budget_minutes, prior_minutes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`, [s.org.id, p.code, p.name, p.customer, p.costCenter, p.rate !== null || p.monthlyPrice !== null || p.fixedPrice !== null, p.rate, p.monthlyPrice, p.plannedMinutes, p.fixedPrice, p.budgetMinutes, p.priorMinutes]);
      await audit(c, actor, s.org.id, 'project.create', 'project', made[0].id, null, made[0]);
    }
    return { rows, created: fresh.length, unused: list.unused, skipped: list.skipped };
  });
}
