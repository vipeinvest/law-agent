import ExcelJS from 'exceljs';
import { ApiError } from './api';
import { unpackedSize } from './zip-size';
import { decodeText, parseCsv } from '@/domain/read-text';

export * from '@/domain/read-text';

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

/** How the sheet shows a time: `[h]:mm` counts hours beyond a day, and old files from a Mac count days from 1904. */
interface TimeFormat {
  total: boolean;
  from1904: boolean;
  /** A date shown with its time, also at midnight. */
  timed: boolean;
}

function cellText(v: ExcelJS.CellValue, f: TimeFormat): string {
  if (v == null) return '';
  if (v instanceof Date) {
    // ExcelJS gives dates as UTC Date; times-only cells have 1899-12-30 base
    const y = v.getUTCFullYear();
    if (y < 1905) {
      // 38:30 is one day and 14:30 hours; without the brackets it is the time of day, as at the end of a night shift
      const all = Math.floor((v.getTime() - (f.from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30))) / 60_000 + 0.01); // seconds are cut off, 07:59:59.999 is 8:00
      const min = f.total ? all : all % 1440;
      return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
    }
    const min = Math.floor((v.getTime() - Date.UTC(y, v.getUTCMonth(), v.getUTCDate())) / 60_000 + 0.01);
    return `${y}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}${min || f.timed ? ` ${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}` : ''}`;
  }
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue, f);
    if ('text' in v) return String((v as { text: string }).text);
    return String(v);
  }
  return String(v);
}

/** Text of a cell the way the sheet shows it: merged cells only once in a line, 0.5 shown as 50 % with its sign. */
function shown(cell: ExcelJS.Cell): string {
  if (cell.isMerged && cell.master.col !== cell.col) return '';
  const n = typeof cell.value === 'number' ? cell.value : cell.result;
  return typeof n === 'number' && cell.numFmt?.includes('%') ? `${Math.round(n * 10_000) / 100}%` : cellText(cell.value, { total: /\[h+\]/i.test(cell.numFmt ?? ''), from1904: !!cell.worksheet.workbook.properties.date1904, timed: /h/i.test(cell.numFmt ?? '') });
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
      for (let c = 1; c <= Math.min(row.cellCount, MAX_COLUMNS); c++) vals.push(shown(row.getCell(c)));
      rows.push(vals);
    });
    // columns behind the last one with something in it are no choice
    const width = rows.reduce((n, r) => Math.max(n, r.findLastIndex((x) => x) + 1), 0);
    if (!width) return;
    for (const [i, r] of rows.entries()) rows[i] = Array.from({ length: width }, (_, c) => r[c] ?? '');
    // header = first row with >= 2 non-empty cells
    const wide = rows.findIndex(isWide);
    const hi = Math.max(wide, 0);
    (wide < 0 ? narrow : out).push({ sheet: ws.name, headers: rows[hi].map((h, i) => h || `Spalte ${i + 1}`), rows: rows.slice(hi + 1).filter((r) => r.some((x) => x)), above: rows.slice(0, hi) });
  });
  return out.length || !opts.oneColumn ? out : narrow;
}
