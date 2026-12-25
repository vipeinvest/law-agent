/**
 * Reads PDFs and takes them apart. Runs in a thread of its own (see pdf-pages.ts), because a file can be built so that it
 * needs any amount of time and memory. Node loads this file as it is: no imports from the app, only types that can be erased.
 */
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { PDFArray, PDFContentStream, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectCopier, PDFPage, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFContext, type PDFObject, type PDFPageLeaf } from 'pdf-lib';
import { getDocumentProxy } from 'unpdf';

/** locked: needs a password; protected: may be read but not changed; fixed: holds something that would get lost. */
export type Whole = 'locked' | 'protected' | 'fixed';
export interface PdfText {
  /** Text per page, with fields and notes after it; a tab stands for a wide gap. Null = locked. */
  pages: string[] | null;
  /** Why it can only be handed on whole. */
  whole: Whole | null;
}
export interface PdfPart {
  file: number;
  /** Counted from 0; null = all. */
  pages: number[] | null;
}
export type PdfJob = { files: Array<{ name: string; bytes: Uint8Array }>; maxPages: number; split?: { parts: PdfPart[]; title: string; maxBytes: number; maxTotal: number } };
export interface PdfDone {
  files: PdfText[];
  parts: Array<{ bytes: Uint8Array; text: string }>;
}

export class PdfError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const PRINT = 'Bitte über „Drucken“ neu als PDF speichern.';
const unreadable = (name: string) => new PdfError(400, `„${name}“ lässt sich nicht lesen. Bitte die Datei neu als PDF speichern.`);
const N = (s: string) => PDFName.of(s);

export interface OpenPdf extends PdfText {
  name: string;
  bytes: Uint8Array;
  /** What stands in the pages themselves, without fields and notes. */
  content: string[];
  doc: PDFDocument | null;
}

interface TextItem {
  str?: string;
  hasEOL?: boolean;
  width?: number;
  height?: number;
}
/** What a reader sees: per page the text of the page itself, and that of fields and notes on it. */
async function textOf(bytes: Uint8Array, maxPages: number, tooMany: (n: number) => Error): Promise<{ content: string[]; pages: string[] }> {
  const doc = await getDocumentProxy(bytes.slice()); // takes the buffer over
  try {
    if (doc.numPages > maxPages) throw tooMany(doc.numPages);
    const content: string[] = [];
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      let size = 10;
      let text = '';
      for (const x of (await page.getTextContent()).items as TextItem[]) {
        const gap = !x.str?.trim() && !x.hasEOL && (x.width ?? 0) > size * 1.2;
        if (x.str?.trim() && x.height) size = x.height;
        text += (gap ? '\t' : (x.str ?? '')) + (x.hasEOL ? '\n' : '');
      }
      const notes = (await page.getAnnotations())
        .filter((a: any) => !((a.annotationFlags ?? 0) & HIDDEN) && (a.subtype === 'Widget' || a.subtype === 'FreeText'))
        .map((a: any) => (a.subtype === 'Widget' ? (a.fieldType === 'Btn' ? '' : [a.fieldValue ?? ''].flat().join(' ')) : (a.contentsObj?.str ?? '')))
        .filter((t: string) => t.trim());
      content.push(text);
      pages.push([text, ...notes].join('\n').replace(/^\n/, ''));
      page.cleanup();
    }
    return { content, pages };
  } finally {
    await doc.loadingTask.destroy();
  }
}

export async function openPdf(name: string, bytes: Uint8Array, maxPages: number): Promise<OpenPdf> {
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) throw new PdfError(400, `„${name}“ ist kein PDF.`);
  let doc: PDFDocument | null = null;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (!/is encrypted/i.test(String((e as Error)?.message))) throw unreadable(name);
  }
  let text: { content: string[]; pages: string[] };
  try {
    text = await textOf(bytes, maxPages, (n) => new PdfError(400, `„${name}“ hat ${n} Seiten, möglich sind ${maxPages}. Bitte in mehrere Dateien aufteilen.`));
  } catch (e) {
    if (e instanceof PdfError) throw e;
    if ((e as Error)?.name === 'PasswordException') return { name, bytes, pages: null, content: [], whole: 'locked', doc: null };
    throw unreadable(name);
  }
  const open: OpenPdf = { name, bytes, ...text, whole: null, doc };
  if (!doc) return { ...open, whole: 'protected' };
  try {
    if (doc.getPageCount() !== text.pages.length || (hasOldObjects(bytes) && text.content.some((t) => !t.trim()))) open.whole = 'fixed';
    else checkSplittable(doc);
  } catch (e) {
    if (!(e instanceof PdfError) && !(e instanceof Error)) throw e;
    open.whole = 'fixed';
  }
  return open;
}

/** The same object several times: programs may disagree which one counts. With text this is compared; a scan has none. */
function hasOldObjects(bytes: Uint8Array): boolean {
  const seen = new Set<string>();
  for (const m of Buffer.from(bytes).toString('latin1').matchAll(/(?:^|[\r\n\s])(\d{1,8}) (\d{1,5}) obj\b/g)) {
    if (seen.has(m[1])) return true;
    seen.add(m[1]);
  }
  return false;
}

const refuse = (what: string) => new PdfError(422, `${what} ${PRINT}`);

function checkSplittable(doc: PDFDocument): void {
  const layers = doc.catalog.lookupMaybe(N('OCProperties'), PDFDict)?.lookupMaybe(N('D'), PDFDict);
  if (layers && ((layers.lookupMaybe(N('OFF'), PDFArray)?.size() ?? 0) > 0 || layers.lookup(N('BaseState')) === N('OFF'))) throw refuse('Diese Datei enthält ausgeblendete Ebenen.');
  for (const page of doc.getPages()) for (const a of annotations(page.node)) if (visible(a) && NEEDS_LOOK.includes(nameOf(a, 'Subtype')) && !appearance(a) && !fieldType(a)) throw refuse('Diese Datei enthält Anmerkungen, die sich nicht übernehmen lassen.');
}

// --- fields and notes become part of the page ---

/** Invisible, hidden, no view. */
const HIDDEN = 1 | 2 | 32;
/** Shown as an icon or not at all; what they point to does not go along. */
const NOT_DRAWN = ['Link', 'Popup', 'Text', 'FileAttachment', 'Sound', 'Movie', 'Screen', 'RichMedia', 'PrinterMark', 'TrapNet', '3D'];
const NEEDS_LOOK = ['FreeText', 'Stamp', 'Widget', 'Ink', 'Redact', 'Watermark'];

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
/** Fields without a picture get one below; buttons and signatures without one show nothing. */
function fieldType(a: PDFDict): string {
  let d: PDFDict | undefined = a;
  for (let i = 0; d && i < 20; i++) {
    const t = nameOf(d, 'FT');
    if (t) return t;
    d = d.lookupMaybe(N('Parent'), PDFDict);
  }
  return '';
}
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
export function flatten(doc: PDFDocument): void {
  const { context } = doc;
  const acro = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  if (acro) {
    try {
      const redraw = String(acro.lookup(N('NeedAppearances'))) === 'true';
      const form = doc.getForm();
      if (redraw) for (const f of form.getFields()) form.markFieldAsDirty(f.ref);
      form.updateFieldAppearances();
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
      node.wrapContentStreams(context.register(context.stream('q\n')), context.register(context.stream('\nQ\n')));
      node.addContentStream(context.register(context.stream(`${draw.join('\n')}\n`)));
    }
    node.delete(N('Annots'));
  }
}

// --- only what a page draws goes along with it ---

type List = 'XObject' | 'Font' | 'Pattern' | 'Shading' | 'ExtGState' | 'Properties';
const LISTS: List[] = ['XObject', 'Font', 'Pattern', 'Shading', 'ExtGState', 'Properties'];
type Used = Record<List, Set<string>>;
const OPERATORS: Record<string, List> = { Do: 'XObject', Tf: 'Font', scn: 'Pattern', SCN: 'Pattern', sh: 'Shading', gs: 'ExtGState', BDC: 'Properties', DP: 'Properties' };

/** The names that operators use, told apart by operator: "/F1" can be a font and a form. */
export function namesUsed(text: string, used: Used = Object.fromEntries(LISTS.map((l) => [l, new Set<string>()])) as Used): Used {
  let names: string[] = [];
  const token = /%[^\r\n]*|\((?:[^()\\]|\\[\s\S])*|<<|>>|<[^<>]*>|\/([^\s/<>[\](){}%]*)|[^\s/<>[\](){}%]+|[[\](){}>]/g;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const t = m[0];
    if (t[0] === '(') {
      // strings may hold brackets: go on until they are closed
      let depth = 0;
      let i = m.index;
      for (; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '(') depth++;
        else if (text[i] === ')' && --depth === 0) break;
      }
      token.lastIndex = i + 1;
    } else if (m[1] !== undefined) names.push(m[1]);
    else if (t === 'ID') {
      const end = /\sEI(?=[\s/]|$)/g;
      end.lastIndex = token.lastIndex;
      const found = end.exec(text);
      token.lastIndex = found ? end.lastIndex : text.length;
      names = [];
    } else if (/^[A-Za-z'"]/.test(t)) {
      if (t === 'true' || t === 'false' || t === 'null') continue;
      const list = OPERATORS[t];
      if (list && names.length) used[list].add(names[names.length - 1]);
      names = [];
    }
  }
  return used;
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
const UNSAFE = 'Diese Datei ist so aufgebaut, dass sie sich nicht sicher aufteilen lässt.';

class Pruner {
  readonly context: PDFContext;
  /** Forms and the like that bring their own lists look the same on every page. */
  private readonly done = new Map<PDFObject, PDFRef>();
  constructor(context: PDFContext) {
    this.context = context;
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
    const out = pick(all, ['ColorSpace', 'ProcSet']);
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

  private entry(list: List, value: PDFObject, used: Used, depth: number, all: PDFDict): PDFObject {
    const o = this.context.lookup(value);
    if (list === 'Properties') return this.context.obj({});
    if (list === 'Shading' || !o) return value;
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

  private once(o: PDFObject, make: () => PDFObject): PDFRef {
    const known = this.done.get(o);
    if (known) return known;
    const ref = this.context.register(make());
    this.done.set(o, ref);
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
      else namesUsed(text, used); // an old way of writing: it uses the lists of the page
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
          dict.set(N(key), this.once(mask, () => PDFRawStream.of(inner, mask.contents)));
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
    else namesUsed(text, used);
    return out;
  }
}

const PAGE = ['Type', 'MediaBox', 'CropBox', 'Rotate', 'Contents', 'UserUnit'];
const pruners = new WeakMap<PDFDocument, Pruner>();

/** A new file with nothing but these pages: no links to other pages, no attachments, nothing hidden of other people. */
async function takePages(doc: PDFDocument, indices: number[], title: string): Promise<Uint8Array> {
  let pruner = pruners.get(doc);
  if (!pruner) {
    checkSplittable(doc);
    flatten(doc);
    pruners.set(doc, (pruner = new Pruner(doc.context)));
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
    node.set(N('Resources'), pruner.resources(resources instanceof PDFDict ? resources : (doc.context.obj({}) as PDFDict), pruner.text(contents)));
    if (group instanceof PDFDict) node.set(N('Group'), pick(group, ['Type', 'S', 'CS', 'I', 'K']));
    const copy = copier.copy(node);
    out.addPage(PDFPage.of(copy, out.context.register(copy), out));
  }
  out.setTitle(title);
  out.setProducer('Fairhours');
  out.setCreator('Fairhours');
  return out.save();
}
/** The content of a page without anything else its streams may carry. */
function streamsOf(context: PDFContext, c: PDFObject | undefined): PDFObject[] {
  const o = context.lookup(c);
  if (o instanceof PDFArray) return o.asArray().flatMap((x) => streamsOf(context, x));
  if (o instanceof PDFRawStream) return [context.register(PDFRawStream.of(pick(o.dict, ['Filter', 'DecodeParms', 'Length']), o.contents))];
  return o instanceof PDFContentStream && c ? [c instanceof PDFRef ? c : context.register(o)] : [];
}

/** The whole file as it was, but without what no page shows any more: pages that were taken out, older versions, attachments. */
async function cleanWhole(doc: PDFDocument): Promise<Uint8Array | null> {
  const { context, catalog } = doc;
  const pages = new Set<PDFObject>(doc.getPages().map((p) => p.node));
  for (const key of ['AF', 'PieceInfo', 'Collection', 'OpenAction', 'AA', 'Metadata']) catalog.delete(N(key));
  const names = catalog.lookupMaybe(N('Names'), PDFDict);
  for (const key of ['EmbeddedFiles', 'JavaScript']) names?.delete(N(key));
  for (const p of doc.getPages()) {
    for (const key of ['AF', 'PieceInfo', 'AA', 'Metadata']) p.node.delete(N(key));
    const list = p.node.lookupMaybe(N('Annots'), PDFArray);
    for (let i = (list?.size() ?? 0) - 1; i >= 0; i--) {
      const a = list!.lookup(i);
      if (a instanceof PDFDict && nameOf(a, 'Subtype') === 'FileAttachment') list!.remove(i);
    }
  }
  const seen = new Set<PDFRef>();
  const todo: Array<PDFObject | undefined> = [context.trailerInfo.Root, context.trailerInfo.Info];
  while (todo.length) {
    const o = todo.pop();
    if (o instanceof PDFRef) {
      if (!seen.has(o)) (seen.add(o), todo.push(context.lookup(o)));
    } else if (o instanceof PDFArray) todo.push(...o.asArray());
    else if (o instanceof PDFDict) {
      if (nameOf(o, 'Type') === 'Page' && !pages.has(o)) return null; // somebody still points to a page that is gone
      todo.push(...o.values());
    } else if (o instanceof PDFStream) todo.push(o.dict);
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!seen.has(ref)) context.delete(ref);
  return doc.save({ updateFieldAppearances: false });
}

const bare = (s: string) => s.replace(/\s+/g, '');
/** The part once more, as a reader sees it: it has to show what was shown when the pages were given to somebody. */
async function check(open: OpenPdf, pages: number[], part: Uint8Array): Promise<void> {
  const again = await textOf(part, pages.length, () => new Error('more pages')).catch(() => null);
  if (!again || again.content.length !== pages.length || !pages.every((p, i) => bare(again.content[i]).startsWith(bare(open.content[p])))) throw new PdfError(422, `„${open.name}“ lässt sich nicht sicher aufteilen. ${PRINT}`);
}

/** Pages of a file as a file of its own. */
export async function partOf(open: OpenPdf, pages: number[] | null, title: string): Promise<{ bytes: Uint8Array; text: string }> {
  const all = !pages || pages.length === open.pages?.length;
  const text = open.pages ? (pages ?? [...open.pages.keys()]).map((i) => open.pages![i]).join('\n') : '';
  try {
    if (all) {
      // unchanged, so signatures and passwords stay
      if (!open.doc || Buffer.from(open.bytes).includes('/ByteRange')) return { bytes: open.bytes, text };
      const every = [...open.content.keys()];
      const own = await PDFDocument.load(open.bytes, { updateMetadata: false });
      const bytes = (await cleanWhole(own)) ?? (await takePages(open.doc, every, title));
      await check(open, every, bytes);
      return { bytes, text };
    }
    if (open.whole || !open.doc) throw new PdfError(422, `„${open.name}“ lässt sich nicht aufteilen. ${open.whole === 'fixed' ? PRINT : 'Bitte ohne Kennwortschutz speichern.'}`);
    const bytes = await takePages(open.doc, pages!, title);
    await check(open, pages!, bytes);
    return { bytes, text };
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
    parts.push(part);
  }
  return { files: open.map(({ pages, whole }) => ({ pages, whole })), parts };
}

if (!isMainThread && workerData?.pdfJob) {
  runJob(workerData.pdfJob).then(
    (done) => {
      // several parts can be the same bytes only when a file is given whole; each buffer is handed over once
      const buffers = new Set<ArrayBuffer>();
      for (const p of done.parts) {
        if (p.bytes.byteLength !== p.bytes.buffer.byteLength || buffers.has(p.bytes.buffer as ArrayBuffer)) p.bytes = p.bytes.slice();
        buffers.add(p.bytes.buffer as ArrayBuffer);
      }
      parentPort!.postMessage({ done }, [...buffers]);
    },
    (e) => parentPort!.postMessage({ error: { status: e instanceof PdfError ? e.status : 500, message: String(e?.message ?? e) } }),
  );
}
