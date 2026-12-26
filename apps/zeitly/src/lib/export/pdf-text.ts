import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import type { PDFDocument, PDFFont } from 'pdf-lib';

/**
 * Arimo has the letter widths of Helvetica and, unlike the built-in PDF fonts, the letters of all European names.
 * The files are saved with glyphs padded to 4 bytes (fontTools, glyf.padding = 4): fontkit drops letters from a subset
 * when a glyph has an odd length – the text can still be copied then, but does not print.
 */
let files: Promise<[Buffer, Buffer]> | null = null;
function fontFiles(): Promise<[Buffer, Buffer]> {
  files ??= Promise.all([readFile(join(process.cwd(), 'public/fonts/Arimo-Regular.ttf')), readFile(join(process.cwd(), 'public/fonts/Arimo-Bold.ttf'))]);
  files.catch(() => (files = null));
  return files;
}

/** Setting a text means going through the rules of the font; a folder repeats the same times and words thousands of times. */
function remembering(font: PDFFont): PDFFont {
  const [encode, width] = [font.encodeText.bind(font), font.widthOfTextAtSize.bind(font)];
  const codes = new Map<string, ReturnType<typeof encode>>();
  const widths = new Map<string, number>();
  font.encodeText = (text) => {
    let code = codes.get(text);
    if (!code) codes.set(text, (code = encode(text)));
    return code;
  };
  font.widthOfTextAtSize = (text, size) => {
    let full = widths.get(text);
    if (full === undefined) widths.set(text, (full = width(text, 1000)));
    return full * (size / 1000);
  };
  return font;
}

export async function embedFonts(doc: PDFDocument): Promise<{ font: PDFFont; bold: PDFFont }> {
  doc.registerFontkit(fontkit);
  const [regular, heavy] = await fontFiles();
  // without ligatures a reader can search and copy every letter
  const opts = { subset: true, features: { liga: false } };
  return { font: remembering(await doc.embedFont(regular, opts)), bold: remembering(await doc.embedFont(heavy, opts)) };
}

const known = new WeakMap<PDFFont, Set<number>>();
/** The text on one line; what the font cannot show (emoji, for example) becomes "?". */
export function printable(font: PDFFont, s: string): string {
  let set = known.get(font);
  if (!set) known.set(font, (set = new Set(font.getCharacterSet())));
  let out = '';
  for (const ch of s.normalize('NFC').replace(/\s+/g, ' ')) out += set.has(ch.codePointAt(0)!) ? ch : '?';
  return out;
}

/** Shortened with "…" to the given width. */
export function fit(font: PDFFont, size: number, s: string, width: number): string {
  let str = printable(font, s);
  if (font.widthOfTextAtSize(str, size) <= width) return str;
  let [lo, hi] = [0, str.length];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (font.widthOfTextAtSize(`${str.slice(0, mid)}…`, size) <= width) lo = mid;
    else hi = mid - 1;
  }
  str = `${str.slice(0, lo).trimEnd()}…`;
  return str;
}

/** Lines that are no wider than given; a word that is too long on its own is cut. */
export function wrap(font: PDFFont, size: number, s: string, width: number): string[] {
  const lines: string[] = [];
  const wide = (t: string) => font.widthOfTextAtSize(t, size) > width;
  let line = '';
  for (let word of printable(font, s).trim().split(' ')) {
    if (line && wide(`${line} ${word}`)) {
      lines.push(line);
      line = '';
    }
    while (!line && wide(word)) {
      let n = word.length - 1;
      while (n > 1 && wide(word.slice(0, n))) n--;
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    line = line ? `${line} ${word}` : word;
  }
  return line || !lines.length ? [...lines, line] : lines;
}
