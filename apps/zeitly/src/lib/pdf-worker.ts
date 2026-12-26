/**
 * Reads PDFs and takes them apart. Runs in a process of its own (see pdf-pages.ts), because a file can be built so that it
 * needs any amount of time and memory. Node loads this file as it is: no imports from the app, only types that can be erased.
 */
import { createHash } from 'node:crypto';
import { PDFArray, PDFContentStream, PDFContext, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectCopier, PDFPage, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFObject, type PDFPageLeaf } from 'pdf-lib';
import { getDocumentProxy } from 'unpdf';

/** locked: needs a password; protected: may be read but not changed; signed: a change would break the signature. These go to one person, unchanged. fixed: cannot be handed out like this. */
export type Whole = 'locked' | 'protected' | 'signed' | 'fixed';
export interface PdfText {
  /** Text per page, with fields and notes after it; a tab stands for a wide gap. Null = locked. */
  pages: string[] | null;
  whole: Whole | null;
  /** What the pages weigh one by one, each with its own copy of shared pictures and fonts. */
  weight: number;
}
export interface PdfPart {
  file: number;
  /** Counted from 0; null = all. */
  pages: number[] | null;
}
export type PdfJob = { files: Array<{ name: string; bytes: Uint8Array }>; maxPages: number; split?: { parts: PdfPart[]; title: string; maxBytes: number; maxTotal: number } };
export interface PdfDone {
  files: PdfText[];
  /** look = the same for the same pages, also when a program writes them anew. */
  parts: Array<{ bytes: Uint8Array; text: string; look: string }>;
}

export class PdfError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
/** Not "print it as a PDF": a browser takes hidden parts along, and hidden layers become visible. */
const PRINT = 'Bitte im Lohnprogramm neu als PDF ausgeben, am besten eine Datei je Person.';
const unreadable = (name: string) => new PdfError(400, `„${name}“ lässt sich nicht lesen. Bitte die Datei neu als PDF ausgeben.`);
const N = (s: string) => PDFName.of(s);

export interface OpenPdf extends PdfText {
  name: string;
  bytes: Uint8Array;
  /** What stands in the pages themselves, and in the fields and notes on them. */
  content: string[];
  notes: string[][];
  doc: PDFDocument | null;
  /** Per page the text that lies beside it; read once. */
  off?: string[];
}

interface TextItem {
  str?: string;
  hasEOL?: boolean;
  width?: number;
  height?: number;
  transform?: number[];
}
/** What a reader sees: per page the text of the page itself, and that of fields and notes on it. */
async function textOf(bytes: Uint8Array, maxPages: number, tooMany: (n: number) => Error, boxes?: number[][]): Promise<{ content: string[]; notes: string[][]; pages: string[]; refs: string[]; off: string[] }> {
  const doc = await getDocumentProxy(bytes.slice()); // takes the buffer over
  try {
    if (doc.numPages > maxPages) throw tooMany(doc.numPages);
    const content: string[] = [];
    const pages: string[] = [];
    const all: string[][] = [];
    const refs: string[] = [];
    const off: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      let size = 10;
      let text = '';
      let beside = '';
      const box = boxes?.[i - 1];
      for (const x of (await page.getTextContent()).items as TextItem[]) {
        const gap = !x.str?.trim() && !x.hasEOL && (x.width ?? 0) > size * 1.2;
        if (x.str?.trim() && x.height) size = x.height;
        if (box && x.str?.trim() && x.transform && isBeside(x, box)) beside += x.str;
        text += (gap ? '\t' : (x.str ?? '')) + (x.hasEOL ? '\n' : '');
      }
      const notes = (await page.getAnnotations())
        .filter((a: any) => !((a.annotationFlags ?? 0) & HIDDEN) && (a.subtype === 'Widget' || a.subtype === 'FreeText'))
        .map((a: any) => (a.subtype === 'Widget' ? (a.fieldType === 'Btn' ? '' : [a.fieldValue ?? ''].flat().join(' ')) : (a.contentsObj?.str ?? '')))
        .filter((t: string) => t.trim());
      off.push(beside);
      content.push(text);
      all.push(notes);
      refs.push(page.ref ? `${page.ref.num} ${page.ref.gen}` : '');
      pages.push([text, ...notes].join('\n').replace(/^\n/, ''));
      page.cleanup();
    }
    return { content, notes: all, pages, refs, off };
  } finally {
    await doc.loadingTask.destroy();
  }
}

/** A line that runs out of the page or stands at its very edge is an untidy layout; only what lies clearly beside it is hidden. */
const EDGE = 20;
function isBeside(x: TextItem, box: number[]): boolean {
  const [a, b, , , e, f] = x.transform!;
  const long = Math.hypot(a, b) || 1;
  const [dx, dy] = [((x.width ?? 0) * a) / long, ((x.width ?? 0) * b) / long];
  return Math.max(e, e + dx) < box[0] - EDGE || Math.min(e, e + dx) > box[2] + EDGE || Math.max(f, f + dy) < box[1] - EDGE || Math.min(f, f + dy) > box[3] + EDGE;
}

export async function openPdf(name: string, bytes: Uint8Array, maxPages: number): Promise<OpenPdf> {
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) throw new PdfError(400, `„${name}“ ist kein PDF.`);
  let doc: PDFDocument | null = null;
  let twice = false;
  try {
    ({ doc, twice } = await load(bytes));
  } catch (e) {
    if (!/is encrypted/i.test(String((e as Error)?.message))) throw unreadable(name);
  }
  let text: Awaited<ReturnType<typeof textOf>>;
  try {
    text = await textOf(bytes, maxPages, (n) => new PdfError(400, `„${name}“ hat ${n} Seiten, möglich sind ${maxPages}. Bitte in mehrere Dateien aufteilen.`));
  } catch (e) {
    if (e instanceof PdfError) throw e;
    if ((e as Error)?.name === 'PasswordException') return { name, bytes, pages: null, content: [], notes: [], whole: 'locked', weight: bytes.length, doc: null };
    throw unreadable(name);
  }
  const { refs, content, notes, pages } = text;
  const open: OpenPdf = { name, bytes, content, notes, pages, whole: null, weight: bytes.length, doc };
  if (!doc) return { ...open, whole: 'protected' };
  if (Buffer.from(bytes).includes('/ByteRange')) return { ...open, whole: 'signed' };
  try {
    // two programs read the file; they have to find the same pages in the same order, and only one version of each object
    const same = !twice && doc.getPageCount() === refs.length && doc.getPages().every((p, i) => !refs[i] || refs[i] === `${p.ref.objectNumber} ${p.ref.generationNumber}`);
    if (!same) open.whole = 'fixed';
    else checkSplittable(doc);
  } catch {
    open.whole = 'fixed';
  }
  return open;
}

/** Also says whether an object is in the file several times: programs may disagree which one counts. */
async function load(bytes: Uint8Array): Promise<{ doc: PDFDocument; twice: boolean }> {
  const { assign } = PDFContext.prototype;
  const seen = new Set<string>();
  let twice = false;
  PDFContext.prototype.assign = function (ref, object) {
    if (seen.has(ref.tag)) twice = true;
    seen.add(ref.tag);
    return assign.call(this, ref, object);
  };
  try {
    return { doc: await PDFDocument.load(bytes, { updateMetadata: false }), twice };
  } finally {
    PDFContext.prototype.assign = assign;
  }
}

const refuse = (what: string) => new PdfError(422, `${what} ${PRINT}`);

function checkSplittable(doc: PDFDocument): void {
  const some = (d: PDFDict, key: string) => (d.lookupMaybe(N(key), PDFArray)?.size() ?? 0) > 0;
  const layers = doc.catalog.lookupMaybe(N('OCProperties'), PDFDict)?.lookupMaybe(N('D'), PDFDict);
  const rules = doc.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFDict && nameOf(o, 'Type') === 'OCMD');
  if (rules || (layers && (some(layers, 'OFF') || some(layers, 'AS') || layers.lookup(N('BaseState')) === N('OFF')))) throw refuse('Diese Datei enthält ausgeblendete Ebenen.');
  for (const page of doc.getPages()) for (const a of annotations(page.node)) if (visible(a) && nameOf(a, 'Subtype') !== 'Widget' && !appearance(a)) throw refuse('Diese Datei enthält Anmerkungen, die sich nicht übernehmen lassen.');
}

// --- fields and notes become part of the page ---

/** Invisible, hidden, no view. */
const HIDDEN = 1 | 2 | 32;
/** Shown as an icon or not at all; what they point to does not go along. */
const NOT_DRAWN = ['Link', 'Popup', 'Text', 'FileAttachment', 'Sound', 'Movie', 'Screen', 'RichMedia', 'PrinterMark', 'TrapNet', '3D'];

const nameOf = (d: PDFDict, key: string): string => {
  const v = d.lookup(N(key));
  return v instanceof PDFName ? v.decodeText() : '';
};
const annotations = (page: PDFPageLeaf): PDFDict[] =>
  (page.lookupMaybe(N('Annots'), PDFArray)?.asArray() ?? []).map((x) => page.context.lookup(x)).filter((x): x is PDFDict => x instanceof PDFDict);
const visible = (a: PDFDict) => {
  const f = a.lookup(N('F'));
  return !((f instanceof PDFNumber ? f.asNumber() : 0) & HIDDEN) && !NOT_DRAWN.includes(nameOf(a, 'Subtype'));
};
function appearance(a: PDFDict): PDFRawStream | PDFContentStream | null {
  const n = a.lookup(N('AP')) instanceof PDFDict ? (a.lookup(N('AP')) as PDFDict).lookup(N('N')) : undefined;
  const o = n instanceof PDFDict ? n.lookup(N(nameOf(a, 'AS') || 'Off')) : n;
  if (o instanceof PDFRawStream || o instanceof PDFContentStream) return o;
  return n instanceof PDFDict ? EMPTY(a.context) : null;
}
const EMPTY = (context: PDFContext) => context.stream('', { BBox: [0, 0, 1, 1] }) as PDFRawStream;
const numbers = (a: PDFArray | undefined, otherwise: number[]): number[] => {
  const n = a?.asArray().map((_, i) => a.lookup(i)).map((x) => (x instanceof PDFNumber ? x.asNumber() : NaN)) ?? [];
  return n.length === otherwise.length && n.every(Number.isFinite) ? n : otherwise;
};

/** Once per file, before pages are taken out of it. */
export async function flatten(doc: PDFDocument, pruner: Pruner): Promise<void> {
  const { context } = doc;
  const acro = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  if (acro) {
    try {
      const redraw = String(acro.lookup(N('NeedAppearances'))) === 'true';
      const form = doc.getForm();
      if (redraw) for (const f of form.getFields()) form.markFieldAsDirty(f.ref);
      form.updateFieldAppearances();
      await doc.flush(); // writes the font of the fields
    } catch {
      throw refuse('Diese Datei enthält Formularfelder, die sich nicht übernehmen lassen.');
    }
  }
  for (const page of doc.getPages()) {
    const { node } = page;
    const draw: string[] = [];
    for (const a of annotations(node).filter(visible)) {
      const look = appearance(a);
      if (!look) continue;
      const box = numbers(look.dict.lookupMaybe(N('BBox'), PDFArray), [0, 0, 0, 0]);
      const m = numbers(look.dict.lookupMaybe(N('Matrix'), PDFArray), [1, 0, 0, 1, 0, 0]);
      const rect = numbers(a.lookupMaybe(N('Rect'), PDFArray), [0, 0, 0, 0]);
      const corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
      const [xs, ys] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
      const [left, bottom, wide, high] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
      if (!wide || !high) continue;
      const [x, y] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3])];
      const [sx, sy] = [Math.abs(rect[2] - rect[0]) / wide, Math.abs(rect[3] - rect[1]) / high];
      const dict = look.dict.clone(context);
      dict.set(N('Type'), N('XObject'));
      dict.set(N('Subtype'), N('Form'));
      const form = look instanceof PDFRawStream ? PDFRawStream.of(dict, look.contents) : context.flateStream(look.getUnencodedContents(), Object.fromEntries(dict.entries().filter(([k]) => !['Filter', 'DecodeParms', 'Length'].includes(k.decodeText())).map(([k, v]) => [k.decodeText(), v])));
      node.normalize();
      const name = node.newXObject('Fh', context.register(form));
      draw.push(`q ${[sx, 0, 0, sy, x - left * sx, y - bottom * sy].map((n) => n.toFixed(5)).join(' ')} cm ${name} Do Q`);
    }
    if (draw.length) {
      // whatever the page leaves open is closed first, else the fields land somewhere else
      const { low, end } = walk(pruner.text(node.get(N('Contents'))));
      const before = 1 + Math.max(0, -low);
      node.wrapContentStreams(context.register(context.stream('q\n'.repeat(before))), context.register(context.stream('\nQ'.repeat(before + end) + '\n')));
      node.addContentStream(context.register(context.stream(`${draw.join('\n')}\n`)));
    }
    node.delete(N('Annots'));
  }
}

// --- only what a page draws goes along with it ---

type List = 'XObject' | 'Font' | 'Pattern' | 'Shading' | 'ExtGState' | 'Properties' | 'ColorSpace';
const LISTS: List[] = ['XObject', 'Font', 'Pattern', 'Shading', 'ExtGState', 'Properties', 'ColorSpace'];
type Used = Record<List, Set<string>>;
const OPERATORS: Record<string, List> = { Do: 'XObject', Tf: 'Font', scn: 'Pattern', SCN: 'Pattern', sh: 'Shading', gs: 'ExtGState', BDC: 'Properties', DP: 'Properties', cs: 'ColorSpace', CS: 'ColorSpace' };
type Matrix = number[];
const times = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

/** Left, bottom, right, top. */
type Box = number[];
const ALL: Box = [-Infinity, -Infinity, Infinity, Infinity];
const both = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const area = (b: Box) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const point = (m: Matrix, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** The box around a rectangle after it was turned or scaled. */
function around(m: Matrix, [l, b, r, t]: Box): Box {
  const [xs, ys] = [0, 1].map((k) => [point(m, l, b), point(m, r, b), point(m, r, t), point(m, l, t)].map((p) => p[k]));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
const ONE: Matrix = [1, 0, 0, 1, 0, 0];

interface Walk {
  /** The names that operators use, told apart by operator: "/F1" can be a font and a form. */
  used: Used;
  /** What is drawn, and where. */
  drawn: Array<{ name: string; at: Matrix; clip: Box }>;
  /** How often text is written where the content itself cuts it off. */
  cut: number;
  /** Lowest and last depth of saved states. */
  low: number;
  end: number;
}
/** Goes through the content as a viewer does. White space in a PDF includes NUL. */
export function walk(text: string, start: Matrix = ONE, within: Box = ALL): Walk {
  const used = Object.fromEntries(LISTS.map((l) => [l, new Set<string>()])) as Used;
  const drawn: Walk['drawn'] = [];
  const saved: Array<{ at: Matrix; clip: Box }> = [];
  let [at, depth, low] = [start, 0, 0];
  // the area a path cuts out, as the box around it; and where text is written
  let clip = within;
  let path: Box | null = null;
  let cuts = false;
  let cut = 0;
  let line = ONE;
  let lead = 0;
  const move = (x: number, y: number) => (line = times([1, 0, 0, 1, x, y], line));
  let names: string[] = [];
  let numbers: number[] = [];
  let image = -1;
  const token = /%[^\r\n]*|\(|<<|>>|<[^<>]*>|\/([^\s\0/<>[\](){}%]*)|[^\s\0/<>[\](){}%]+|[[\](){}>]/g;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const t = m[0];
    if (t === '(') {
      // strings may hold brackets: go on until they are closed
      let open = 0;
      let i = m.index;
      for (; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '(') open++;
        else if (text[i] === ')' && --open === 0) break;
      }
      token.lastIndex = i + 1;
    } else if (m[1] !== undefined) names.push(m[1]);
    else if (/^[+-]?[\d.]/.test(t)) numbers.push(Number.parseFloat(t));
    else if (t === 'BI') [image, names] = [token.lastIndex, []];
    else if (t === 'ID' && image >= 0) {
      const space = names.findIndex((n) => n === 'CS' || n === 'ColorSpace');
      if (space >= 0 && names[space + 1]) used.ColorSpace.add(names[space + 1]);
      token.lastIndex = endOfImage(text, text.slice(image, m.index), token.lastIndex);
      [image, names, numbers] = [-1, [], []];
    } else if (/^[A-Za-z'"]/.test(t) && !['true', 'false', 'null'].includes(t)) {
      const list = OPERATORS[t];
      const name = names[names.length - 1];
      if (list && name !== undefined) used[list].add(name);
      const n = numbers;
      if (t === 'q') (saved.push({ at, clip }), depth++);
      else if (t === 'Q') {
        ({ at, clip } = saved.pop() ?? { at, clip });
        depth--;
        low = Math.min(low, depth);
      } else if (t === 'cm' && n.length >= 6) at = times(n.slice(-6), at);
      else if (t === 'Do' && name !== undefined) drawn.push({ name, at, clip });
      else if (/^(re|m|l|c|v|y)$/.test(t)) {
        const add = t === 're' ? around(at, [n[0], n[1], n[0] + n[2], n[1] + n[3]]) : n.flatMap((x, i) => (i % 2 ? [] : [[...point(at, x, n[i + 1]), ...point(at, x, n[i + 1])]])).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);
        path = path ? [Math.min(path[0], add[0]), Math.min(path[1], add[1]), Math.max(path[2], add[2]), Math.max(path[3], add[3])] : add;
      } else if (t === 'W' || t === 'W*') cuts = true;
      else if (/^(n|f|F|f\*|S|s|B|B\*|b|b\*)$/.test(t)) {
        if (cuts && path && !path.some(Number.isNaN)) clip = both(clip, path);
        [path, cuts] = [null, false];
      } else if (t === 'BT') line = ONE;
      else if (t === 'Tm' && n.length >= 6) line = n.slice(-6);
      else if ((t === 'Td' || t === 'TD') && n.length >= 2) {
        if (t === 'TD') lead = -n[1];
        move(n[0], n[1]);
      } else if (t === 'TL') lead = n[0] ?? 0;
      else if (t === 'T*') move(0, -lead);
      else if (/^(Tj|TJ|'|")$/.test(t)) {
        if (t.length === 1) move(0, -lead);
        const [x, y] = point(times(line, at), 0, 0);
        if (x < clip[0] - EDGE || x > clip[2] + EDGE || y < clip[1] - EDGE || y > clip[3] + EDGE) cut++;
      }
      [names, numbers] = [[], []];
    }
  }
  return { used, drawn, cut, low, end: depth };
}
export const namesUsed = (text: string): Used => walk(text).used;

/** Behind the EI of a picture written into the content. Its data can hold anything, so guessing is not enough. */
function endOfImage(text: string, dict: string, from: number): number {
  const get = (...keys: string[]) => dict.match(new RegExp(`/(?:${keys.join('|')})[\\s\\0]*(\\[[^\\]]*\\]|/?[^\\s\\0/<>\\[\\]]+)`))?.[1];
  const filter = get('Filter', 'F');
  const first = filter?.match(/\/?(\w+)/)?.[1];
  let at = from + 1; // one white space after ID
  if (!filter) {
    const [w, h] = [Number(get('Width', 'W')), Number(get('Height', 'H'))];
    const mask = /true/.test(get('ImageMask', 'IM') ?? '');
    const bits = mask ? 1 : Number(get('BitsPerComponent', 'BPC'));
    const parts = mask ? 1 : { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4 }[(get('ColorSpace', 'CS') ?? '').replace('/', '')] ?? (/Indexed|\/I\b/.test(get('ColorSpace', 'CS') ?? '') ? 1 : NaN);
    const size = Math.ceil((w * bits * parts) / 8) * h;
    if (!Number.isFinite(size)) throw refuse(UNSAFE);
    at += size;
  } else if (/^(ASCII85Decode|A85)$/.test(first!)) at = text.indexOf('~>', at) + 2;
  else if (/^(ASCIIHexDecode|AHx)$/.test(first!)) at = text.indexOf('>', at) + 1;
  else {
    // packed data: the first EI that stands alone and is followed by what looks like content
    const end = /EI(?=[\s\0]|$)/g;
    end.lastIndex = at;
    for (let m = end.exec(text); m; m = end.exec(text)) if (!/[^\t\n\r -~]/.test(text.slice(m.index + 2, m.index + 40).replace(/\([^)]*(\)|$)/g, '')) && /^[\s\0]*($|[\d.+/[(<%-]|(?:q|Q|S|s|f|F|B|b|n|W|h|BT|ET|EMC|BI|BX|EX)(?![\w])|f\*|B\*|b\*|W\*)/.test(text.slice(m.index + 2, m.index + 40))) return m.index + 2;
    throw refuse(UNSAFE);
  }
  const rest = /^[\s\0]*EI(?=[\s\0]|$)/.exec(text.slice(at, at + 40));
  if (at < from || !rest) throw refuse(UNSAFE);
  return at + rest[0].length;
}

const FORM = ['Type', 'Subtype', 'FormType', 'BBox', 'Matrix', 'Filter', 'DecodeParms', 'Length'];
const TILE = ['Type', 'PatternType', 'PaintType', 'TilingType', 'BBox', 'XStep', 'YStep', 'Matrix', 'Filter', 'DecodeParms', 'Length'];
const SMOOTH = ['Type', 'PatternType', 'Shading', 'Matrix'];
const IMAGE = ['Type', 'Subtype', 'Width', 'Height', 'ColorSpace', 'BitsPerComponent', 'Decode', 'ImageMask', 'Interpolate', 'Intent', 'SMaskInData', 'Matte', 'Mask', 'Filter', 'DecodeParms', 'Length'];
const TYPE3 = ['Type', 'Subtype', 'Name', 'FontBBox', 'FontMatrix', 'CharProcs', 'Encoding', 'FirstChar', 'LastChar', 'Widths', 'FontDescriptor', 'ToUnicode'];
const STATE = ['Type', 'LW', 'LC', 'LJ', 'ML', 'D', 'RI', 'OP', 'op', 'OPM', 'BG', 'BG2', 'UCR', 'UCR2', 'TR', 'TR2', 'HT', 'FL', 'SM', 'SA', 'BM', 'CA', 'ca', 'AIS', 'TK'];

function pick(d: PDFDict, keys: string[]): PDFDict {
  const out = d.context.obj({}) as PDFDict;
  for (const k of keys) if (d.get(N(k))) out.set(N(k), d.get(N(k))!);
  return out;
}
export const UNSAFE = 'Diese Datei ist so aufgebaut, dass sie sich nicht sicher aufteilen lässt.';

class Pruner {
  readonly context: PDFContext;
  /** Forms and the like that bring their own lists look the same on every page. */
  private readonly done = new Map<PDFObject, PDFRef>();
  private readonly masks = new Map<PDFObject, PDFRef>();
  private readonly layers: boolean;
  /** Per picture the part of it that was shown first. */
  private readonly shown = new Map<PDFObject, Box>();
  /** Pictures of which a page hides a large part, and on how many pages: the same on several is the paper of the company. */
  private readonly hiding = new Map<PDFObject, number>();
  constructor(doc: PDFDocument) {
    this.context = doc.context;
    this.layers = !!doc.catalog.get(N('OCProperties'));
  }

  text(c: PDFObject | undefined): string {
    const o = this.context.lookup(c);
    if (o instanceof PDFArray) return o.asArray().map((x) => this.text(x)).join('\n');
    if (o instanceof PDFRawStream) {
      const parms = o.dict.lookup(N('DecodeParms'));
      for (const p of parms instanceof PDFArray ? parms.asArray().map((x) => this.context.lookup(x)) : [parms]) {
        const predictor = p instanceof PDFDict ? p.lookup(N('Predictor')) : undefined;
        if (predictor instanceof PDFNumber && predictor.asNumber() > 1) throw refuse(UNSAFE);
      }
      return Buffer.from(decodePDFRawStream(o).decode()).toString('latin1');
    }
    if (o instanceof PDFContentStream) return Buffer.from(o.getUnencodedContents()).toString('latin1');
    return '';
  }

  /** New lists with only what the content draws, and in it again only that. */
  resources(all: PDFDict, content: string, depth = 0): PDFDict {
    if (depth > 12) throw refuse(UNSAFE);
    const { context } = this;
    const used = namesUsed(content);
    const out = pick(all, ['ProcSet']);
    // a name that stands before its operator but was not found by reading: the content was misread
    for (const m of content.replace(/\((?:\\[^]|[^\\()])*\)/g, '()').matchAll(/\/([^\s\0/<>[\](){}%]+)[\s\0]+(Do|gs|sh|scn|SCN)(?![\w])/g)) if (!used[OPERATORS[m[2]]].has(m[1])) throw refuse(UNSAFE);
    const kept = Object.fromEntries(LISTS.map((l) => [l, new Map<string, PDFObject>()])) as Record<List, Map<string, PDFObject>>;
    // what has no lists of its own uses those of the page, which can add names; so go on until nothing is new
    for (let more = true; more; ) {
      more = false;
      for (const list of LISTS) {
        const from = all.lookup(N(list));
        for (const name of [...used[list]]) {
          if (kept[list].has(name)) continue;
          const value = from instanceof PDFDict ? from.get(N(name)) : undefined;
          more = true;
          // a colour space can be named directly, and a pattern can be missing in a plain colour; everything else has to be there
          if (value === undefined && !['ColorSpace', 'Properties'].includes(list)) throw refuse(UNSAFE);
          kept[list].set(name, value === undefined ? context.obj(null) : this.entry(list, value, used, depth, all));
        }
      }
    }
    for (const list of LISTS) {
      const found = [...kept[list]].filter(([, v]) => v !== context.obj(null));
      if (!found.length) continue;
      const d = context.obj({}) as PDFDict;
      for (const [name, v] of found) d.set(N(name), v);
      out.set(N(list), d);
    }
    return out;
  }

  /**
   * A sheet with the payslips of several people, of which each page shows a part: the whole of it would go along.
   * A logo over the edge or a scan a little larger than the page is none.
   */
  look(page: PDFPage): void {
    const { x, y, width, height } = page.getCropBox();
    const box = [x, y, x + width, y + height];
    const paper = width * height;
    const budget = { left: 5000 };
    const go = (all: PDFObject | undefined, content: string, at: Matrix, clip: Box, depth: number): number => {
      const forms = all instanceof PDFDict ? all.lookup(N('XObject')) : undefined;
      const seen = walk(content, at, clip);
      let { cut } = seen;
      for (const d of seen.drawn) {
        if (budget.left-- <= 0 || depth > 12) throw refuse(UNSAFE);
        const o = forms instanceof PDFDict ? forms.lookup(N(d.name)) : undefined;
        if (!(o instanceof PDFRawStream)) continue;
        if (nameOf(o.dict, 'Subtype') === 'Form') {
          const m = times(numbers(o.dict.lookupMaybe(N('Matrix'), PDFArray), ONE), d.at);
          const own = numbers(o.dict.lookupMaybe(N('BBox'), PDFArray), [NaN, 0, 0, 0]);
          // a form that shows a part of itself is how sheets are cut up; one line is enough
          cut += 3 * go(o.dict.lookup(N('Resources')) ?? all, this.text(o), m, Number.isFinite(own[0]) ? both(d.clip, around(m, [Math.min(own[0], own[2]), Math.min(own[1], own[3]), Math.max(own[0], own[2]), Math.max(own[1], own[3])])) : d.clip, depth + 1);
          continue;
        }
        const [a, b, c, e] = d.at;
        if (Math.min(Math.abs(a) + Math.abs(e), Math.abs(b) + Math.abs(c)) > 1) continue; // askew: the box around it says nothing
        const whole = around(d.at, [0, 0, 1, 1]);
        const part = both(both(whole, d.clip), box);
        const hidden = area(whole) - area(part);
        if (!area(part) || !area(whole)) {
          if (hidden > 0.1 * paper) throw refuse(UNSAFE);
          continue;
        }
        if (hidden > 0.3 * paper) this.hiding.set(o, (this.hiding.get(o) ?? 0) + 1);
        const [w, h] = [whole[2] - whole[0], whole[3] - whole[1]];
        const share = [(part[0] - whole[0]) / w, (part[1] - whole[1]) / h, (part[2] - whole[0]) / w, (part[3] - whole[1]) / h];
        const first = this.shown.get(o);
        if (!first) this.shown.set(o, share);
        else if (hidden > 0.05 * paper && first.some((v, i) => Math.abs(v - share[i]) > 0.1)) throw refuse(UNSAFE);
      }
      return cut;
    };
    const { node } = page;
    // three lines or more that the page itself cuts off are no accident
    if (go(this.context.lookup(node.getInheritableAttribute(N('Resources'))), this.text(node.get(N('Contents'))), ONE, ALL, 0) > 2) throw refuse(UNSAFE);
  }

  settle(): void {
    if ([...this.hiding.values()].some((n) => n < 2)) throw refuse(UNSAFE);
  }

  private entry(list: List, value: PDFObject, used: Used, depth: number, all: PDFDict): PDFObject {
    const o = this.context.lookup(value);
    // a layer in a file without a list of layers: some programs show it, some do not
    if (list === 'Properties' && o instanceof PDFDict && /^OC/.test(nameOf(o, 'Type')) && !this.layers) throw refuse(UNSAFE);
    if (list === 'Properties') return this.context.obj({});
    if (list === 'Shading' || list === 'ColorSpace' || !o) return value;
    if (list === 'Font') {
      if (!(o instanceof PDFDict) || nameOf(o, 'Subtype') !== 'Type3') return value;
      return o.lookup(N('Resources')) instanceof PDFDict ? this.once(o, () => this.type3(o, used, depth, all)) : this.type3(o, used, depth, all);
    }
    if (list === 'ExtGState') return o instanceof PDFDict ? this.state(o, used, depth, all) : value;
    if (list === 'Pattern') {
      if (o instanceof PDFDict) return pick(o, SMOOTH);
      return this.drawing(o, TILE, used, depth);
    }
    const kind = o instanceof PDFStream ? nameOf(o.dict, 'Subtype') : '';
    if (kind === 'Image') return this.image(o as PDFRawStream);
    if (kind === 'Form') return this.drawing(o, FORM, used, depth);
    throw refuse(UNSAFE);
  }

  private add(text: string, used: Used): void {
    const more = namesUsed(text);
    for (const l of LISTS) for (const n of more[l]) used[l].add(n);
  }

  private once(o: PDFObject, make: () => PDFObject, done = this.done): PDFRef {
    const known = done.get(o);
    if (known) return known;
    const ref = this.context.register(make());
    done.set(o, ref);
    return ref;
  }

  /** A form, a tile or the group of a mask. */
  private drawing(o: PDFObject, keys: string[], used: Used, depth: number): PDFObject {
    if (!(o instanceof PDFRawStream)) throw refuse(UNSAFE);
    const own = o.dict.lookup(N('Resources'));
    const make = () => {
      const text = this.text(o);
      const dict = pick(o.dict, keys);
      const group = o.dict.lookup(N('Group'));
      if (group instanceof PDFDict) dict.set(N('Group'), pick(group, ['Type', 'S', 'CS', 'I', 'K']));
      if (own instanceof PDFDict) dict.set(N('Resources'), this.resources(own, text, depth + 1));
      else this.add(text, used); // an old way of writing: it uses the lists of the page
      return PDFRawStream.of(dict, o.contents);
    };
    return own instanceof PDFDict ? this.once(o, make) : this.context.register(make());
  }

  private image(o: PDFRawStream): PDFObject {
    return this.once(o, () => {
      const dict = pick(o.dict, IMAGE);
      for (const key of ['Mask', 'SMask']) {
        const mask = o.dict.lookup(N(key));
        if (mask instanceof PDFRawStream && mask !== o) {
          const inner = pick(mask.dict, IMAGE);
          if (inner.lookup(N('Mask')) instanceof PDFStream) inner.delete(N('Mask'));
          dict.set(N(key), this.once(mask, () => PDFRawStream.of(inner, mask.contents), this.masks));
        }
      }
      return PDFRawStream.of(dict, o.contents);
    });
  }

  private state(o: PDFDict, used: Used, depth: number, all: PDFDict): PDFDict {
    const out = pick(o, STATE);
    const font = o.lookup(N('Font'));
    if (font instanceof PDFArray && font.size() === 2) out.set(N('Font'), this.context.obj([this.entry('Font', font.get(0), used, depth, all), font.get(1)]));
    const mask = o.lookup(N('SMask'));
    if (mask instanceof PDFName) out.set(N('SMask'), mask);
    if (mask instanceof PDFDict) {
      const m = pick(mask, ['Type', 'S', 'BC', 'TR']);
      const group = this.context.lookup(mask.get(N('G')));
      if (group) m.set(N('G'), this.drawing(group, FORM, used, depth));
      out.set(N('SMask'), m);
    }
    return out;
  }

  private type3(o: PDFDict, used: Used, depth: number, all: PDFDict): PDFDict {
    const out = pick(o, TYPE3);
    const glyphs = o.lookup(N('CharProcs'));
    const text = glyphs instanceof PDFDict ? glyphs.values().map((v) => this.text(v)).join('\n') : '';
    const own = o.lookup(N('Resources'));
    const drawn = (own instanceof PDFDict ? own : all).lookup(N('XObject'));
    // a letter is a small picture; one that draws a form could hold a page of somebody else
    if (drawn instanceof PDFDict) for (const name of namesUsed(text).XObject) {
      const x = drawn.lookup(N(name));
      if (x instanceof PDFStream && nameOf(x.dict, 'Subtype') !== 'Image') throw refuse(UNSAFE);
    }
    if (own instanceof PDFDict) out.set(N('Resources'), this.resources(own, text, depth + 1));
    else this.add(text, used);
    return out;
  }
}

const PAGE = ['Type', 'MediaBox', 'CropBox', 'Rotate', 'Contents', 'UserUnit'];
const pruners = new WeakMap<PDFDocument, Pruner>();

/** A new file with nothing but these pages: no links to other pages, no attachments, nothing hidden of other people. */
async function takePages(doc: PDFDocument, indices: number[], title: string, unbounded = false): Promise<{ bytes: Uint8Array; weight: number }> {
  let pruner = pruners.get(doc);
  if (!pruner) {
    checkSplittable(doc);
    pruner = new Pruner(doc);
    await flatten(doc, pruner);
    // all pages, also when only some are taken: what a page hides can be what another one shows
    for (const page of doc.getPages()) pruner.look(page);
    pruner.settle();
    pruners.set(doc, pruner);
  }
  const out = await PDFDocument.create();
  const copier = PDFObjectCopier.for(doc.context, out.context);
  for (const i of indices) {
    const { node: page } = doc.getPage(i);
    const node = page.clone(doc.context) as PDFPageLeaf;
    for (const key of ['MediaBox', 'CropBox', 'Rotate'].map(N)) {
      const value = page.getInheritableAttribute(key);
      if (value) node.set(key, value);
    }
    const contents = page.get(N('Contents'));
    const resources = doc.context.lookup(page.getInheritableAttribute(N('Resources')));
    const group = page.lookup(N('Group'));
    for (const key of node.keys()) if (!PAGE.includes(key.decodeText())) node.delete(key);
    node.set(N('Contents'), doc.context.obj(streamsOf(doc.context, contents)));
    const content = pruner.text(contents);
    node.set(N('Resources'), pruner.resources(resources instanceof PDFDict ? resources : (doc.context.obj({}) as PDFDict), content));
    if (unbounded) (node.delete(N('CropBox')), node.delete(N('Rotate')), node.set(N('MediaBox'), doc.context.obj([-14000, -14000, 14000, 14000])));
    if (group instanceof PDFDict) node.set(N('Group'), pick(group, ['Type', 'S', 'CS', 'I', 'K']));
    const copy = copier.copy(node);
    out.addPage(PDFPage.of(copy, out.context.register(copy), out));
  }
  // notes that programs leave for themselves, wherever they stand
  let count = 0;
  for (const [, o] of out.context.enumerateIndirectObjects()) {
    const d = o instanceof PDFStream ? o.dict : o;
    if (!(d instanceof PDFDict)) continue;
    for (const key of ['Metadata', 'PieceInfo', 'AF', 'OPI', 'Alternates', 'StructParent', 'StructParents', 'LastModified']) d.delete(N(key));
    if (nameOf(d, 'Type') === 'Page') count++;
  }
  if (count !== indices.length) throw refuse(UNSAFE);
  out.setTitle(title);
  out.setProducer('Fairhours');
  out.setCreator('Fairhours');
  const weight = out.getPages().reduce((n, p) => n + weigh(out, p), 0);
  return { bytes: await out.save(), weight };
}
/** The content of a page without anything else its streams may carry. */
function streamsOf(context: PDFContext, c: PDFObject | undefined): PDFObject[] {
  const o = context.lookup(c);
  if (o instanceof PDFArray) return o.asArray().flatMap((x) => streamsOf(context, x));
  if (o instanceof PDFRawStream) return [context.register(PDFRawStream.of(pick(o.dict, ['Filter', 'DecodeParms', 'Length']), o.contents))];
  return o instanceof PDFContentStream && c ? [c instanceof PDFRef ? c : context.register(o)] : [];
}

const bare = (s: string) => s.replace(/[\s\0]+/g, '');
const BLOCK = 40;
/** Text beside the pages of the file. The same on every page, such as a line of the printer, says nothing about anybody. */
async function besides(open: OpenPdf): Promise<boolean[]> {
  if (!open.off) {
    open.off = [];
    const all = open.doc!.getPages();
    for (let i = 0; i < all.length; i += BLOCK) {
      const pages = all.slice(i, i + BLOCK);
      const boxes = pages.map((p) => p.getCropBox()).map(({ x, y, width, height }) => [x, y, x + width, y + height]);
      const { off } = await textOf((await takePages(open.doc!, pages.map((_, k) => i + k), '', true)).bytes, BLOCK, () => new Error('more pages'), boxes);
      open.off.push(...off.map((t) => bare(t).replace(/\d/g, '')));
    }
  }
  const { off } = open;
  const same = off.length > 1 && off.every((t) => t === off[0]);
  return off.map((t) => !!t && !same);
}
/** The part once more, as a reader sees it: it has to show what was shown when the pages were given to somebody, and hold no text beside the page. */
async function check(open: OpenPdf, pages: number[], part: Uint8Array): Promise<void> {
  const again = await textOf(part, pages.length, () => new Error('more pages')).catch(() => null);
  const beside = await besides(open).catch((e) => {
    if (e instanceof PdfError) throw e;
    return null;
  });
  const same = pages.every((p, i) => {
    const text = bare(again?.content[i] ?? '\0');
    return text.startsWith(bare(open.content[p])) && open.notes[p].every((n) => text.includes(bare(n))) && beside?.[p] === false;
  });
  if (!same || again?.content.length !== pages.length) throw new PdfError(422, `„${open.name}“ lässt sich nicht sicher aufteilen. ${PRINT}`);
}

/** Pictures and content of a part. Names a program gives anew each time are left out, and so are fonts. */
async function lookOf(part: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(part, { updateMetadata: false });
  const pruner = new Pruner(doc);
  const sha = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex');
  const drawn = (text: string) => sha(text.replace(/\/[^\s\0/<>[\](){}%]+/g, '/'));
  const all = doc.context.enumerateIndirectObjects().flatMap(([, o]) => {
    const kind = o instanceof PDFRawStream ? nameOf(o.dict, 'Subtype') : '';
    return kind === 'Image' ? [sha((o as PDFRawStream).contents)] : kind === 'Form' ? [drawn(pruner.text(o))] : [];
  });
  return sha([...doc.getPages().map((p) => drawn(pruner.text(p.node.get(N('Contents'))))), ...all.sort()].join());
}

/** What a page weighs on its own: everything its lists lead to. */
function weigh(doc: PDFDocument, page: PDFPage): number {
  const seen = new Set<PDFObject>();
  const go = (x: PDFObject | undefined): number => {
    const o = doc.context.lookup(x);
    if (!o || seen.has(o)) return 0;
    if (o instanceof PDFDict || o instanceof PDFArray || o instanceof PDFStream) seen.add(o);
    if (o instanceof PDFRawStream) return o.contents.length + go(o.dict);
    if (o instanceof PDFArray) return o.asArray().reduce((n, v) => n + go(v), 0);
    return o instanceof PDFDict ? o.entries().reduce((n, [k, v]) => n + (k === N('Parent') ? 0 : go(v)), 0) : 0;
  };
  return go(page.node.get(N('Contents'))) + go(page.node.getInheritableAttribute(N('Resources')));
}

/** Pages of a file as a file of its own. */
export async function partOf(open: OpenPdf, pages: number[] | null, title: string): Promise<{ bytes: Uint8Array; text: string; look: string; weight: number }> {
  const every = [...(open.pages?.keys() ?? [])];
  const wanted = pages ?? every;
  const text = open.pages ? wanted.map((i) => open.pages![i]).join('\n') : '';
  try {
    if (open.whole && open.whole !== 'fixed' && (!pages || pages.length === every.length)) return { bytes: open.bytes, text, look: createHash('sha256').update(open.bytes).digest('hex'), weight: open.bytes.length }; // unchanged
    if (open.whole || !open.doc) throw new PdfError(422, `„${open.name}“ lässt sich nicht aufteilen. ${open.whole === 'fixed' || open.whole === 'signed' ? PRINT : 'Bitte ohne Kennwortschutz speichern.'}`);
    const { bytes, weight } = await takePages(open.doc, wanted, title);
    await check(open, wanted, bytes);
    return { bytes, text, look: title ? await lookOf(bytes) : '', weight };
  } catch (e) {
    if (e instanceof PdfError) throw e;
    console.warn('[documents] splitting failed', e instanceof Error ? e.message : e);
    throw new PdfError(422, `„${open.name}“ lässt sich nicht aufteilen. ${PRINT}`);
  }
}

export async function runJob(job: PdfJob): Promise<PdfDone> {
  const open: OpenPdf[] = [];
  let left = job.maxPages;
  for (const f of job.files) {
    if (left < 1) throw new PdfError(400, `Zusammen höchstens ${job.maxPages} Seiten auf einmal.`);
    const o = await openPdf(f.name, f.bytes, left);
    left -= o.pages?.length ?? 1;
    // say it before somebody has gone through all pages, not after
    if (!job.split && !o.whole) {
      try {
        // in blocks: all pages at once need several times the memory of the file
        const every = [...o.pages!.keys()];
        o.weight = 0;
        for (let i = 0; i < every.length; i += BLOCK) o.weight += (await partOf(o, every.slice(i, i + BLOCK), '')).weight;
      } catch {
        o.whole = 'fixed';
      }
    }
    open.push(o);
  }
  const parts: PdfDone['parts'] = [];
  const taken = new Set<string>();
  let total = 0;
  for (const p of job.split?.parts ?? []) {
    const o = open[p.file];
    const count = Math.max(o?.pages?.length ?? 1, 1);
    const pages = p.pages && [...p.pages].sort((x, y) => x - y);
    for (const i of pages ?? [...Array(count).keys()]) {
      const key = `${p.file}:${i}`;
      if (!o || taken.has(key) || i >= count) throw new PdfError(400, 'Eine Seite ist doppelt oder falsch zugeordnet. Bitte die Seite neu laden.');
      taken.add(key);
    }
    const part = await partOf(o, pages, job.split!.title);
    if (part.bytes.length > job.split!.maxBytes) throw new PdfError(400, `Ein Dokument aus „${o.name}“ ist größer als ${job.split!.maxBytes / 1024 / 1024} MB.`);
    total += part.bytes.length;
    if (total > job.split!.maxTotal) throw new PdfError(400, `Die einzelnen Dokumente sind zusammen zu groß. Bitte in zwei oder mehr Schritten verteilen: Stelle einen Teil der Personen auf „Nicht verteilen“ und wiederhole es für die anderen.`);
    parts.push({ bytes: part.bytes, text: part.text, look: part.look });
  }
  return { files: open.map(({ pages, whole, weight }) => ({ pages, whole, weight })), parts };
}

// started by pdf-pages.ts
if (process.env.PDF_JOB && process.send) {
  const answer = (m: object) => process.send!(m, () => process.exit(0));
  process.once('disconnect', () => process.exit(1)); // the app is gone
  process.once('message', (job: PdfJob) =>
    runJob(job).then(
      (done) => answer({ done }),
      (e) => answer({ error: { status: e instanceof PdfError ? e.status : 500, message: String(e?.message ?? e) } }),
    ),
  );
}
