/** Reading of text from spreadsheets: lines and fields, dates, clock times and durations. Pure, also for the browser. */

/** What stands between the fields. A title above the table has none, or only one of its own. */
function separator(text: string): string {
  const lines = text.split(/\r?\n/, 10).filter((l) => l.trim());
  const first = lines[0] ?? '';
  const commas = (l: string) => l.split(',').length - 1;
  // "38,5" is a number and "Huber, Anna" a name
  const between = (l: string) => /(?<!\d),\S|,(?![\d\s])/.test(l);
  const most = (has: (l: string) => boolean) => lines.filter(has).length * 2 >= lines.length;
  // the same number of commas in every line: a ";" is part of a note then
  if (!/[;\t]/.test(first) && between(first) && lines.filter((l) => commas(l) === commas(first)).length * 2 > lines.length) return ',';
  // what the first line has comes first: a ";" further down may be part of a note
  const strong = [';', '\t'].sort((a, b) => Number(first.includes(b)) - Number(first.includes(a)));
  const late = (x: string) => !strong.some((y) => first.includes(y)) && lines.length > 2 && lines.slice(-2).every((l) => l.includes(x));
  // short tables, each below its titles: a tab only comes from a spreadsheet
  const tabs = text.includes('\t') && !lines.some((l) => l.includes(';'));
  return strong.find((x) => most((l) => l.includes(x)) || late(x)) ?? (most(between) ? ',' : (strong.find((x) => first.includes(x)) ?? (tabs ? '\t' : /(?<!\d),|,(?!\d)/.test(first) ? ',' : ';')));
}

/** A quote opens a field when another one closes it right before the next field: not a ditto mark, not `"Wels`. Copied cells hold line breaks, but no tabs with them. */
function isQuote(text: string, at: number, sep: string): boolean {
  const ends = (i: number) => {
    while (text[i] === ' ' || text[i] === '\r') i++;
    return i >= text.length || text[i] === '\n' || text[i] === sep;
  };
  if (ends(at + 1)) return false;
  let i = at + 1;
  while ((i = text.indexOf('"', i)) >= 0) {
    if (text[i + 1] !== '"') return ends(i + 1) && !(sep === '\t' && /\t[^]*\n|\n[^]*\t/.test(text.slice(at, i)));
    i += 2;
  }
  return false;
}

/** CSV with ; , or tab between the fields, or with the given one; quoted fields may hold separators, line breaks and doubled quotes. */
export function parseCsv(text: string, sep = separator(text.replace(/"[^"]*"/g, ''))): string[][] {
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
    } else if (ch === '"' && !cell.trim() && isQuote(text, i, sep)) {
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

/** 02.11.2026, 2.11.26, 02/11/2026 or 2026-11-02; null when it is no day of the calendar. */
export const parseDate = (s: string): string | null => readDate(s, 2000);
/** Day of joining: may lie in the last century, also with two digits ("1.9.98"). */
export const parseHireDate = (s: string): string | null => readDate(s, 1950);

export function readDate(s: string, minYear: number): string | null {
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
  s = s.trim().replace(/^(?:\d{4}-\d{2}-\d{2}[T ]|\d{1,2}\.\d{1,2}\.\d{4}\s+)(?=\d)/, '');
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

/** "26:00" as the end of a shift that began at 18:00, the way sheets write it that count on over midnight. */
export function parseEndTime(s: string, start: string | null): string | null {
  const m = /^(2[4-9]|3\d):([0-5]\d)(?!\d)/.exec(s.trim());
  if (!m || !start) return parseTime(s);
  const length = Number(m[1]) * 60 + Number(m[2]) - Number(start.slice(0, 2)) * 60 - Number(start.slice(3));
  return length > 0 && length <= 16 * 60 ? `${String(Number(m[1]) % 24).padStart(2, '0')}:${m[2]}` : parseTime(s);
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

/** Excel writes CSV files as UTF-8, UTF-16 or, on German Windows, as Windows-1252. */
export function decodeText(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  // lines may end with nothing but a return, as Excel for the Mac writes them
  const lines = (text: string) => (text.includes('\n') ? text : text.replace(/\r/g, '\n'));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return lines(new TextDecoder('utf-16le').decode(bytes));
  try {
    return lines(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return lines(new TextDecoder('windows-1252').decode(bytes));
  }
}

/** "Resturlaub 31.12." or "Resturlaub 2026", read in 2027: the days of the new year are not in it. */
export function leftOfLastYear(heading: string, today: string): boolean {
  const h = heading.toLowerCase();
  const years = [...h.matchAll(/(?<!\d)20(\d\d)(?!\d)|\b31\. ?12\. ?(\d\d)(?!\d)/g)].map((m) => 2000 + Number(m[1] ?? m[2]));
  if (/\d{4} ?[/–-] ?\d{2}/.test(h) && !/\.\d{4}/.test(h)) return false;
  const now = Number(today.slice(0, 4));
  if (years.length) return Math.max(...years) === now - 1;
  return /\b31\. ?(12|dez)|jahresende/.test(h) && today.slice(5, 7) < '10';
}
