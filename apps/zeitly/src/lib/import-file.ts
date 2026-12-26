import ExcelJS from 'exceljs';
import { ApiError } from './api';
import { unpackedSize } from './zip-size';

/** 50,000 rows with a dozen columns take about half of it. */
const MAX_UNPACKED = 100 * 1024 * 1024;
const MAX_COLUMNS = 100;

/** Reading of Excel and CSV files with time records: cells as text, dates, clock times and durations. */
export interface ParsedSheet {
  sheet: string;
  headers: string[];
  rows: string[][];
  /** Lines above the headings, such as a title. */
  above?: string[][];
}

function cellText(v: ExcelJS.CellValue): string {
  if (v == null) return '';
  if (v instanceof Date) {
    // ExcelJS gives dates as UTC Date; times-only cells have 1899-12-30 base
    const y = v.getUTCFullYear();
    if (y < 1905) return `${String(v.getUTCHours()).padStart(2, '0')}:${String(v.getUTCMinutes()).padStart(2, '0')}`;
    return `${y}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`;
  }
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    if ('text' in v) return String((v as { text: string }).text);
    return String(v);
  }
  return String(v);
}

/** Excel writes CSV files as UTF-8, UTF-16 or, on German Windows, as Windows-1252. */
export function decodeText(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** CSV with ; , or tab between the fields; quoted fields may hold separators, line breaks and doubled quotes. */
export function parseCsv(text: string): string[][] {
  // a title above the table has no separators, or only a comma of its own
  const lines = text.split(/\r?\n/, 10).filter((l) => l.trim());
  const sep = [';', '\t'].find((x) => lines[0]?.includes(x) || lines.filter((l) => l.includes(x)).length * 2 >= lines.length) ?? (lines[0]?.includes(',') ? ',' : ';');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    row.push(cell.trim());
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (ch === '"' && !cell.trim()) {
      quoted = true;
      cell = '';
    } else if (ch === sep) endCell();
    else if (ch === '\n') {
      endCell();
      rows.push(row);
      row = [];
    } else if (ch !== '\r') cell += ch;
  }
  endCell();
  rows.push(row);
  return rows.filter((r) => r.some((c) => c));
}

const isWide = (row: string[]) => row.filter((x) => x).length >= 2;

/** An ApiError says why a file is not read; any other error means that it is no spreadsheet. `oneColumn`: a sheet with a single column counts when there is no other. */
export async function parseWorkbook(buf: ArrayBuffer, filename: string, opts: { oneColumn?: boolean } = {}): Promise<ParsedSheet[]> {
  if (/\.csv$/i.test(filename)) {
    const rows = parseCsv(decodeText(buf));
    const hi = Math.max(rows.findIndex(isWide), 0);
    return rows.length ? [{ sheet: 'CSV', headers: rows[hi], rows: rows.slice(hi + 1), above: rows.slice(0, hi) }] : [];
  }
  if (unpackedSize(buf, MAX_UNPACKED) === null) throw new ApiError(400, 'Diese Datei lässt sich nicht lesen: Sie ist zu groß, beschädigt oder keine Excel-Datei (.xlsx). Bitte in Excel nur das Blatt mit den Daten neu speichern, oder als CSV.');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const out: ParsedSheet[] = [];
  const narrow: ParsedSheet[] = [];
  wb.eachSheet((ws) => {
    const rows: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals: string[] = [];
      for (let c = 1; c <= Math.min(Math.max(row.cellCount, 12), MAX_COLUMNS); c++) vals.push(cellText(row.getCell(c).value));
      rows.push(vals);
    });
    if (rows.length === 0) return;
    // header = first row with >= 2 non-empty cells
    const wide = rows.findIndex(isWide);
    const hi = Math.max(wide, 0);
    (wide < 0 ? narrow : out).push({ sheet: ws.name, headers: rows[hi].map((h, i) => h || `Spalte ${i + 1}`), rows: rows.slice(hi + 1).filter((r) => r.some((x) => x)), above: rows.slice(0, hi) });
  });
  return out.length || !opts.oneColumn ? out : narrow;
}

/** 02.11.2026, 2.11.26, 02/11/2026 or 2026-11-02; null when it is no day of the calendar. */
export const parseDate = (s: string): string | null => readDate(s, 2000);
/** Day of joining: may lie in the last century, also with two digits ("1.9.98"). */
export const parseHireDate = (s: string): string | null => readDate(s, 1950);

function readDate(s: string, minYear: number): string | null {
  s = s.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(s);
  const day = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?!\d)/.exec(s) ?? /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/.exec(s);
  if (!iso && !day) return null;
  let [y, m, d] = iso ? [iso[1], iso[2], iso[3]].map(Number) : [Number(day![3].length === 2 ? `20${day![3]}` : day![3]), Number(day![2]), Number(day![1])];
  if (day?.[3].length === 2 && minYear < 2000 && y > new Date().getUTCFullYear() + 1) y -= 100;
  const real = new Date(Date.UTC(y, m - 1, d));
  if (y < minYear || y > 2100 || real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return null;
  return real.toISOString().slice(0, 10);
}

/** 8:30, 08.30, 08:30:00 or the day fraction of an Excel time; 24:00 is midnight. */
export function parseTime(s: string): string | null {
  s = s.trim();
  const m = /^(\d{1,2})[:.](\d{2})(?!\d)/.exec(s);
  if (m) {
    const [h, min] = [Number(m[1]), Number(m[2])];
    if (min > 59 || h > 24 || (h === 24 && min > 0)) return null;
    return `${String(h % 24).padStart(2, '0')}:${m[2]}`;
  }
  const n = Number(s.replace(',', '.'));
  if (s && !Number.isNaN(n) && n > 0 && n < 1) {
    const mins = Math.round(n * 1440) % 1440;
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  }
  return null;
}

/** 7:30, 7,5 (hours) or 450 (minutes). */
export function parseMinutes(s: string): number | null {
  s = s.trim();
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})(?!\d)/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const n = Number(s.replace(',', '.'));
  if (Number.isNaN(n) || n < 0) return null;
  return n <= 24 ? Math.round(n * 60) : Math.round(n); // hours vs minutes heuristic
}
