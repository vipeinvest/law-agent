import { z } from 'zod';

/**
 * A file for the import of a payroll program. Such programs let the office say what stands in which column, so the file
 * follows the office instead of the other way round.
 */
export const FILE_COLUMNS = {
  client: 'Klientennummer',
  pn: 'Personalnummer',
  name: 'Name',
  code: 'Lohnart',
  label: 'Bezeichnung',
  qty: 'Menge oder Betrag',
  units: 'Menge ohne Beträge',
  amount: 'Betrag in Euro',
  unit: 'Einheit',
  ym: 'Monat 2026-12',
  my: 'Monat 12.2026',
  compact: 'Monat 202612',
  month: 'Monat 12',
  year: 'Jahr 2026',
  first: 'Monatserster 01.12.2026',
  last: 'Monatsletzter 31.12.2026',
  text: 'Fester Text',
} as const;
export type FileColumn = keyof typeof FILE_COLUMNS;

/** What stands in the first line, without the examples that explain a column on the page. */
const HEAD: Partial<Record<FileColumn, string>> = { qty: 'Menge', units: 'Einheiten', amount: 'Betrag', ym: 'Monat', my: 'Monat', compact: 'Monat', month: 'Monat', year: 'Jahr', first: 'Von', last: 'Bis', text: '' };

export const SEPARATORS = { ';': 'Strichpunkt', ',': 'Beistrich', '\t': 'Tabulator', '|': 'Senkrechter Strich' } as const;
const plain = (max: number) => z.string().trim().max(max).regex(/^[^\p{Cc}]*$/u);
export const clientSchema = plain(20);

export const fileFormatSchema = z
  .object({
    columns: z
      .array(z.object({ key: z.enum(Object.keys(FILE_COLUMNS) as [FileColumn, ...FileColumn[]]), text: plain(40).optional() }))
      .min(1)
      .max(20),
    separator: z.enum([';', ',', '\t', '|']),
    decimal: z.enum([',', '.']),
    header: z.boolean(),
    charset: z.enum(['windows-1252', 'utf-8']),
    /** Wage types that stay out, by their key. */
    without: z.array(z.string().max(30)).max(60),
  })
  .refine((f) => f.columns.some((c) => c.key === 'code') && f.columns.some((c) => c.key === 'pn') && f.columns.some((c) => ['qty', 'units', 'amount'].includes(c.key)), 'Personalnummer, Lohnart und Menge braucht jede Importdatei.')
  // an amount without a column of its own would be read as hours, or be missing without a word
  .refine((f) => f.columns.some((c) => c.key === 'qty') || (f.columns.some((c) => c.key === 'units') && f.columns.some((c) => c.key === 'amount')), 'Bitte „Menge ohne Beträge“ und „Betrag in Euro“ zusammen verwenden, sonst fehlen Zeilen.');
export type FileFormat = z.infer<typeof fileFormatSchema>;
export type StoredFormat = FileFormat & { client: string };

const cols = (...keys: FileColumn[]) => keys.map((key) => ({ key }));
/** The balance of the time account and the travel that is part of the hours are for reading: a program would pay them once more. */
export const DEFAULT_FORMAT: FileFormat = { columns: cols('pn', 'code', 'qty', 'my'), separator: ';', decimal: ',', header: true, charset: 'windows-1252', without: ['balanceEnd', 'travelIncluded'] };
export const TEMPLATES: Record<string, FileFormat['columns']> = {
  'Kurz': DEFAULT_FORMAT.columns,
  'Mit Klientennummer': cols('client', 'pn', 'code', 'qty', 'month', 'year'),
  'Menge und Betrag getrennt': cols('client', 'pn', 'code', 'units', 'amount', 'my'),
};

export function storedFormat(settings: Record<string, unknown> | null | undefined): StoredFormat | null {
  const raw = (settings ?? {}).payrollFile as { client?: unknown } | undefined;
  const parsed = fileFormatSchema.safeParse(raw);
  return parsed.success ? { ...parsed.data, client: typeof raw?.client === 'string' ? raw.client : '' } : null;
}

/** For a file that leaves the extra hours out: the hours up to 40 were among them, and stay out when they get a wage type of their own. */
export function leftOutToo(settings: Record<string, unknown> | null | undefined): { payrollFile?: StoredFormat } {
  const file = storedFormat(settings);
  if (settings?.differenceSurcharge || !file?.without.includes('mehrarbeit') || file.without.includes('difference')) return {};
  return { payrollFile: { ...file, without: [...file.without, 'difference'] } };
}

export interface FileRow {
  /** Of the wage type; pay items have none. */
  key?: string;
  pn: string;
  name: string;
  /** 2026-12 */
  month: string;
  code: string;
  label: string;
  qty: number;
  unit: string;
}

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function fileCells(f: StoredFormat, r: FileRow): string[] {
  const [year, month] = r.month.split('-');
  const number = (n: number) => n.toFixed(2).replace('.', f.decimal);
  const euro = r.unit === 'Euro';
  return f.columns.map(({ key, text }) => {
    switch (key) {
      case 'client': return f.client;
      case 'pn': return r.pn;
      case 'name': return r.name;
      case 'code': return r.code;
      case 'label': return r.label;
      case 'qty': return number(r.qty);
      case 'units': return euro ? '' : number(r.qty);
      case 'amount': return euro ? number(r.qty) : '';
      case 'unit': return r.unit;
      case 'ym': return r.month;
      case 'my': return `${month}.${year}`;
      case 'compact': return `${year}${month}`;
      case 'month': return String(Number(month));
      case 'year': return year;
      case 'first': return `01.${month}.${year}`;
      case 'last': return `${lastDay(Number(year), Number(month))}.${month}.${year}`;
      case 'text': return text ?? '';
    }
  });
}

/** The lines of the file, the first one with the names of the columns if the program wants one. */
export function fileLines(f: StoredFormat, rows: FileRow[]): string[] {
  const figure = new Set<FileColumn>(['qty', 'units', 'amount']);
  const cell = (v: string, key: FileColumn) => {
    // Excel would take such a text for a formula; a deduction is a figure and stays one
    const safe = !figure.has(key) && /^([=+@]|-\D)/.test(v) ? `'${v}` : v;
    return safe.includes(f.separator) || /["\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = rows.filter((r) => !r.key || !f.without.includes(r.key)).map((r) => fileCells(f, r));
  const head = f.columns.map(({ key }) => HEAD[key] ?? FILE_COLUMNS[key]);
  return [...(f.header ? [head] : []), ...lines].map((l) => l.map((v, i) => cell(v, f.columns[i].key)).join(f.separator));
}

const BEYOND_LATIN: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, 'Š': 0x8a, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99, 'š': 0x9a, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f };
const PLAIN: Record<string, string> = { 'đ': 'd', 'Đ': 'D', 'ł': 'l', 'Ł': 'L', 'ı': 'i' };
/** Letters the old Windows code does not know lose their accent instead of turning into a question mark: Kovač becomes Kovac. */
export function encodeFile(text: string, charset: FileFormat['charset']): Uint8Array {
  if (charset === 'utf-8') return new TextEncoder().encode(text);
  const byte = (ch: string): number | undefined => BEYOND_LATIN[ch] ?? (ch.codePointAt(0)! < 0x80 || (ch.codePointAt(0)! >= 0xa0 && ch.codePointAt(0)! <= 0xff) ? ch.codePointAt(0) : undefined);
  return Uint8Array.from(Array.from(text.normalize('NFC')).flatMap((ch) => {
    const direct = byte(ch);
    if (direct !== undefined) return [direct];
    const base = PLAIN[ch] ?? ch.normalize('NFD').replace(/\p{M}/gu, '');
    return Array.from(base).map((c) => byte(c) ?? 0x3f);
  }));
}

export const importFile = (f: StoredFormat, rows: FileRow[]): Uint8Array => encodeFile(fileLines(f, rows).map((l) => `${l}\r\n`).join(''), f.charset);
