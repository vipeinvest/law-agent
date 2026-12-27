/**
 * The text of an Excel file as it would be copied out of Excel, without a library: the page that checks a timesheet reads
 * the file in the browser of the visitor. Formulas count with the value Excel has stored for them.
 */
export interface SheetText {
  name: string;
  /** Lines with tabs between the cells. */
  text: string;
  /** So many rows are hidden, by a filter for example: they stay out, as when copying what one sees. */
  hidden: number;
  /** The same lines with the hidden columns that hold something, and which cells those are. */
  whole?: string;
  unseen?: number[];
}
/** Unpacked; a year of times takes less than one. */
const MAX_BYTES = 60 * 1024 * 1024;
/** Two for every day of a year. */
const MAX_COLUMNS = 800;
const MAX_ROWS = 20_000;

interface Entry {
  method: number;
  from: number;
  packed: number;
}
/** The table of contents at the end of a ZIP file. */
function entries(buf: ArrayBuffer): Map<string, Entry> | null {
  const v = new DataView(buf);
  let end = buf.byteLength - 22;
  while (end >= 0 && end > buf.byteLength - 66_000 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0 || v.getUint32(end, true) !== 0x06054b50) return null;
  const all = new Map<string, Entry>();
  let at = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0 && at + 46 <= buf.byteLength && v.getUint32(at, true) === 0x02014b50; n--) {
    const [name, extra, comment] = [28, 30, 32].map((o) => v.getUint16(at + o, true));
    const local = v.getUint32(at + 42, true);
    if (at + 46 + name <= buf.byteLength && local + 30 <= buf.byteLength)
      all.set(new TextDecoder().decode(new Uint8Array(buf, at + 46, name)).replace(/^\//, '').toLowerCase(), { method: v.getUint16(at + 10, true), packed: v.getUint32(at + 20, true), from: local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true) });
    at += 46 + name + extra + comment;
  }
  return all;
}

const unescape = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|amp|quot|apos));/gi, (_, hex, dec, name) => (name ? { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[name.toLowerCase() as 'lt']! : ((n) => (n <= 0x10ffff ? String.fromCodePoint(n) : ''))(hex ? parseInt(hex, 16) : Number(dec))));
const attr = (tag: string, name: string) => ((m) => (m ? unescape(m[1] ?? m[2]) : null))(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag));
/** Every element of a name with its content; none of the ones read here holds another of its kind. */
function* elements(xml: string, name: string): Generator<{ tag: string; inner: string; at: number; end: number }> {
  const open = new RegExp(`<(?:\\w+:)?${name}(?=[\\s/>])[^<>]*>`, 'g');
  const close = new RegExp(`</(?:\\w+:)?${name}\\s*>`, 'g');
  for (let m = open.exec(xml); m; m = open.exec(xml)) {
    if (m[0].endsWith('/>')) yield { tag: m[0], inner: '', at: m.index, end: open.lastIndex };
    else {
      close.lastIndex = open.lastIndex;
      const end = close.exec(xml);
      if (!end) return;
      yield { tag: m[0], inner: xml.slice(open.lastIndex, end.index), at: m.index, end: close.lastIndex };
      open.lastIndex = close.lastIndex;
    }
  }
}
/** Texts with several fonts come in pieces; the reading aid of Japanese is none of them. */
function textIn(xml: string): string {
  let plain = '';
  let from = 0;
  for (const aid of elements(xml, 'rPh')) [plain, from] = [plain + xml.slice(from, aid.at), aid.end];
  return [...elements(plain + xml.slice(from), 't')].map((t) => unescape(t.inner)).join('');
}

/** A number: with so many digits behind the comma, "7,30" and not "7,3". */
type Shown = 'date' | 'weekday' | 'month' | 'moment' | 'time' | 'length' | 'clock' | 'percent' | 'number' | { digits: number };
/** What a number format makes of a number. */
function shownAs(id: number, code: string | undefined): Shown {
  if (code === undefined) return id >= 14 && id <= 17 ? 'date' : id === 22 ? 'moment' : id === 46 ? 'length' : (id >= 18 && id <= 21) || id === 45 || id === 47 ? 'time' : id === 9 || id === 10 ? 'percent' : [2, 4, 39, 40].includes(id) ? { digits: 2 } : 'number';
  if (/[0#](?:":"|\\:)00/.test(code)) return 'clock'; // 130 typed for half past one
  const plain = code.split(';')[0].replace(/"[^"]*"|\\.|_.|\*./g, '').toLowerCase();
  if (/\[(?:h+|m+|s+)\]/.test(plain)) return 'length';
  const s = plain.replace(/\[[^\]]*\]/g, '').replace(/general|standard/g, '');
  if (/[hs]/.test(s)) return /[dyjt]/.test(s) ? 'moment' : 'time';
  if (/[yj]/.test(s) && !/[dt]/.test(s)) return 'month';
  if (/^\W*(?:ddd|ttt)[dt]?\W*$/.test(s)) return 'weekday';
  if (/[dtyj]|m/.test(s)) return 'date';
  const digits = /[0#?]\.(0+)/.exec(s)?.[1].length;
  return s.includes('%') ? 'percent' : digits ? { digits } : 'number';
}
const two = (n: number) => String(n).padStart(2, '0');
function show(value: number, as: Shown, from1904: boolean): string {
  if (as === 'percent') return `${String(Math.round(value * 10_000) / 100).replace('.', ',')}%`;
  if (typeof as === 'object') return value.toFixed(as.digits).replace('.', ',');
  if (as === 'clock') return `${Math.floor(value / 100)}:${two(Math.round(value) % 100)}`;
  if (as === 'number') return String(Math.round(value * 1e6) / 1e6).replace('.', ',');
  if (value < 0) return '';
  const all = Math.floor(value * 1440 + 0.01); // seconds are cut off, 07:59:59.999 is 8:00
  if (as === 'length') return `${Math.floor(all / 60)}:${two(all % 60)}`;
  const time = `${two(Math.floor((all % 1440) / 60))}:${two(all % 60)}`;
  if (as === 'time') return time;
  if (value < 1) return value ? time : ''; // a time with the format of a date
  const day = new Date(Date.UTC(1899, 11, 30) + (Math.floor(value) + (from1904 ? 1462 : 0)) * 86_400_000);
  if (!(day.getUTCFullYear() < 2200)) return String(value);
  if (as === 'weekday') return ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][day.getUTCDay()];
  if (as === 'month') return `${['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'][day.getUTCMonth()]} ${day.getUTCFullYear()}`;
  const date = `${two(day.getUTCDate())}.${two(day.getUTCMonth() + 1)}.${day.getUTCFullYear()}`;
  return as === 'moment' ? `${date} ${time}` : date;
}
/** Instead of a formula whose result the program that wrote the file has not stored. */
export const NO_RESULT = '#LEER';
const columnNo = (ref: string) => Array.from(/^[A-Z]{1,3}/.exec(ref)?.[0] ?? '').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

/** The sheets one can see, or null: no Excel file, one of the old kind, with a password, or far too large. */
export async function readXlsx(buf: ArrayBuffer): Promise<SheetText[] | null> {
  const files = entries(buf);
  if (!files?.has('xl/workbook.xml')) return null;
  let left = MAX_BYTES;
  const read = async (name: string): Promise<string> => {
    const e = files.get(name.toLowerCase());
    if (!e) return '';
    const packed = new Uint8Array(buf, e.from, Math.min(e.packed, buf.byteLength - e.from));
    const stream = new Response(packed).body!;
    const reader = (e.method === 8 ? stream.pipeThrough(new DecompressionStream('deflate-raw')) : stream).getReader();
    const text = new TextDecoder();
    const parts: string[] = [];
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      left -= r.value.byteLength;
      if (left < 0) {
        await reader.cancel();
        throw new Error('too large');
      }
      parts.push(text.decode(r.value, { stream: true }));
    }
    return parts.join('') + text.decode();
  };
  try {
    const book = await read('xl/workbook.xml');
    const from1904 = /<(?:\w+:)?workbookPr\s[^>]*date1904\s*=\s*["'](?:1|true)["']/.test(book);
    const targets = new Map([...elements(await read('xl/_rels/workbook.xml.rels'), 'Relationship')].map(({ tag }) => [attr(tag, 'Id'), attr(tag, 'Target') ?? '']));
    const shared = [...elements(await read('xl/sharedStrings.xml'), 'si')].map((x) => textIn(x.inner));
    const styles = await read('xl/styles.xml');
    const codes = new Map([...elements(styles, 'numFmt')].map(({ tag }) => [Number(attr(tag, 'numFmtId')), attr(tag, 'formatCode') ?? '']));
    const formats = [...elements([...elements(styles, 'cellXfs')][0]?.inner ?? '', 'xf')].map(({ tag }) => ((id) => shownAs(id, codes.get(id)))(Number(attr(tag, 'numFmtId') ?? 0)));
    const out: SheetText[] = [];
    for (const { tag } of elements(book, 'sheet')) {
      if (/hidden/i.test(attr(tag, 'state') ?? '')) continue;
      const target = targets.get(attr(tag, '(?:\\w+:)?id')) ?? '';
      const xml = await read(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
      const all: string[][] = [];
      const filled = new Set<number>();
      let hidden = 0;
      const isHidden = (t: string) => /^(?:1|true)$/.test(attr(t, 'hidden') ?? '');
      const unseen = [...elements([...elements(xml, 'cols')][0]?.inner ?? '', 'col')].filter((c) => isHidden(c.tag)).map((c) => [Number(attr(c.tag, 'min')), Number(attr(c.tag, 'max'))]);
      for (const row of elements(xml, 'row')) {
        if (isHidden(row.tag)) {
          if (row.inner.includes('<v>')) hidden++;
          continue;
        }
        const cells: string[] = [];
        const behind: number[] = [];
        let seen = 0;
        for (const c of elements(row.inner, 'c')) {
          const no = columnNo(attr(c.tag, 'r') ?? '') || seen + 1;
          seen = no;
          if (no > MAX_COLUMNS) break;
          const type = attr(c.tag, 't');
          const stored = [...elements(c.inner, 'v')][0]?.inner;
          const v = stored ?? '';
          const text =
            type === 's' ? (shared[Number(v)] ?? '')
            : type === 'inlineStr' ? textIn(c.inner)
            : !stored && type !== 'str' && /<(?:\w+:)?f[\s/>]/.test(c.inner) ? NO_RESULT
            : type === 'e' ? v
            : type === 'str' ? unescape(v)
            : type === 'd' ? v.replace('T', ' ')
            : type === 'b' || v === '' || !Number.isFinite(Number(v)) ? ''
            : show(Number(v), formats[Number(attr(c.tag, 's') ?? 0)] ?? 'number', from1904);
          while (cells.length < no - 1) cells.push('');
          cells.push(text.replace(/\s+/g, ' ').replace(/"/g, '”').trim());
          if (cells[no - 1] && unseen.some(([a, b]) => no >= a && no <= b)) behind.push(no - 1);
        }
        behind.forEach((i) => filled.add(i));
        if (cells.some(Boolean)) all.push(cells);
        if (all.length > MAX_ROWS) break;
      }
      const isUnseen = (i: number) => unseen.some(([a, b]) => i + 1 >= a && i + 1 <= b);
      const seenOnly = unseen.length ? all.map((r) => r.filter((_, i) => !isUnseen(i))).filter((r) => r.some(Boolean)) : all;
      const lines = (rows: string[][]) => rows.map((r) => r.join('\t')).join('\n');
      out.push({ name: attr(tag, 'name') ?? '', text: lines(seenOnly), hidden, ...(filled.size && { whole: lines(all), unseen: [...filled].sort((a, b) => a - b) }) });
    }
    return out;
  } catch {
    return null;
  }
}
