/** Timesheets that people have as files, one for each person or month, made into one text for readTimesheet. */
import { isFirstName } from './first-names';
import { columnOf, KEY, monthNo, MONTH_WORD, readTimesheet, titledName } from './read-timesheet';
import { decodeText, parseCsv } from './read-text';
import { NO_RESULT, readXlsx, type SheetText } from './read-xlsx';
import type { ISODate } from './types';

export interface TimesheetFile {
  name: string;
  data: ArrayBuffer;
}
export const MAX_FILES = 60;

const TOO_OLD = 'dieser Browser kann keine Excel-Dateien öffnen. Bitte die Zeilen kopieren und einfügen';
const UNREADABLE = 'keine Excel- oder CSV-Datei. Alte .xls-Dateien und Dateien mit Kennwort bitte als .xlsx ohne Kennwort speichern';

async function sheetsOf(f: TimesheetFile): Promise<SheetText[] | null> {
  if (!/\.(?:csv|txt)$/i.test(f.name)) return readXlsx(f.data);
  const text = decodeText(f.data);
  // with tabs like the sheets, as they come to stand in one text
  return text.includes('\u0000') ? null : [{ name: '', hidden: 0, text: parseCsv(text).map((r) => r.map((c) => c.replace(/\s+/g, ' ').replace(/"/g, '”')).join('\t')).join('\n') }];
}

/** "Stunden_Lena_Berger_2027.xlsx": what remains without the words for the list and the time it covers. */
const ownWords = (file: string) =>
  file
    .replace(/\.\w{2,5}$/, '')
    .replace(/[_.\-–+()]+/g, ' ')
    .replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' ')
    .replace(/\d+/g, ' ')
    .replace(/(?<!\p{L})(?:\p{L}*(?:liste|zettel|aufzeichnung|nachweis|erfassung|blatt)(?:en)?|stunden|arbeitszeit(?:en)?|zeiten|kopie|copy|final|neu|von|vorlage|tabelle|mappe|book|kw)(?!\p{L})/giu, ' ')
    .split(/\s+/)
    .filter((w) => w && (!MONTH_WORD.test(w) || (isFirstName(w) && !/^august$/i.test(w))))
    .join(' ');

const MONTHS = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
/** The month in the name of a file: "Berger_November_2026", "Stunden 2026-11", "11.2026". */
function monthIn(file: string): string {
  const words = file.replace(/\.\w{2,5}$/, '').split(/[^\p{L}\d]+|(?<=\p{L})(?=\d)|(?<=\p{Ll})(?=\p{Lu})/u);
  const at = words.findIndex((w) => MONTH_WORD.test(w));
  const year = words.find((w) => /^20\d{2}$/.test(w)) ?? (at >= 0 && /^2\d$/.test(words[at + 1] ?? '') ? `20${words[at + 1]}` : ''); // "Feb 26"
  const named = words.filter((w) => MONTH_WORD.test(w) && (!isFirstName(w) || year || /^august$/i.test(w)));
  if (named.length) return named.length === 1 ? `${MONTHS[monthNo(named[0]) - 1]} ${year}`.trim() : '';
  const m = /(?<!\d)(?:(20\d{2})[-_. ]?(0[1-9]|1[0-2])|(0?[1-9]|1[0-2])[-_. ](20\d{2}))(?![-_.]?\d)/.exec(file);
  return m ? `${(m[2] ?? m[3]).padStart(2, '0')}/${m[1] ?? m[4]}` : '';
}

/** What a list says beside the times and nobody misses after the import. */
const ASIDE = /^(?:(?:wochen)?tag|wt|weekday|kw|woche|soll.*|saldo.*|plus.*|minus.*|[-+±].*|über(?:stunden|zeit).*|mehr(?:stunden|arbeit).*|(?:zeit|stunden)?konto.*|diff.*|nacht.*|sonn.*|feier.*|zuschl.*|urlaub.*|krank.*|art|typ|status|summe.*|gesamt.*|#|lfd.*|pos\.?|end.*|plan.*|gleitzeit.*|hinweise?|unterschrift.*|kürzel|spalte ?\d*)$/i;
/** Columns with something in them that a list of times has no place for: projects, notes, the number of a person. */
function moreColumns(text: string): string[] {
  const rows = text.split('\n').map((l) => l.split('\t').map((c) => c.trim()));
  const at = rows.slice(0, 300).findIndex((row) => ((c) => (c.includes('from') && c.includes('to')) || (c.includes('date') && (c.includes('span') || c.includes('total'))))(row.map(columnOf)));
  if (at < 0) return [];
  const cols = rows[at].map(columnOf);
  const work = rows.slice(at + 1).filter((r) => r.some((c, i) => /\d/.test(c) && (cols[i] === 'from' || cols[i] === 'span' || cols[i] === 'total')));
  return rows[at].filter((h, i) => h && h !== NO_RESULT && !cols[i] && !ASIDE.test(h) && work.some((r) => /[\p{L}\d]/u.test(r[i] ?? '') && r[i] !== NO_RESULT && !WEEKDAY.test(r[i])));
}
const WEEKDAY = /^(?:mo|di|mi|do|fr|sa|so)(?:\.|$|\p{L}*tag$|ttwoch$)/iu;

/** The numbers of a file name that are no time: "Mitarbeiter 2", "Personal-Nr 17", "Liste (1)". */
const numbersIn = (file: string) =>
  (
    file
      .replace(/\.\w{2,5}$/, '')
      .replace(/(?<!\d)(?:20\d{2}[-_. ]?(?:0[1-9]|1[0-2])|(?:0?[1-9]|1[0-2])[-_. ]20\d{2}|20\d{2})(?!\d)|(?:kw|woche)[-_. ]*\d+/gi, ' ')
      .match(/\d+/g) ?? []
  ).join(' ');
/** The same file downloaded or copied once more. */
const stem = (file: string) => file.replace(/\.\w{2,5}$/, '').replace(/\s*\(\d+\)|[-_ ]*(?:kopie|copy)(?: von)?[-_ ]*\d*/gi, '').trim().toLowerCase();
const sameBytes = (a: ArrayBuffer, b: ArrayBuffer) => a.byteLength === b.byteLength && ((x, y) => x.every((n, i) => n === y[i]))(new Uint8Array(a), new Uint8Array(b));

interface Piece {
  file: string;
  /** What to call it when it cannot be used. */
  name: string;
  text: string;
  /** Nothing but the day: behind another sheet it would count to the month of that one. */
  undated: boolean;
}
interface Source {
  name: string;
  /** Who it belongs to, as a line above its times; empty when its sheets say so themselves. */
  above: string;
  /** The words of its name, when only they tell whose it is. */
  own: string | null;
  pieces: Piece[];
}
export interface FilesText {
  text: string;
  failed: Array<{ name: string; why: string }>;
  /** One table that holds more than times: better assigned column by column. */
  more: boolean;
  /** Otherwise the headings of what does not come along. */
  lost: string[];
}

/**
 * Sheets without times stay out. Whose times a file has is read from its sheets; where they do not say, from the name of the
 * sheet or the file, and with several files that name stands above its times in any case.
 */
export async function textOfFiles(files: TimesheetFile[], today: ISODate): Promise<FilesText> {
  const failed: FilesText['failed'] = [];
  const sources: Source[] = [];
  const lost = new Set<string>();
  let more = false;
  const chosen = files.slice(0, MAX_FILES);
  for (const [n, f] of chosen.entries()) {
    if (chosen.slice(0, n).some((g) => stem(g.name) === stem(f.name) && sameBytes(g.data, f.data))) {
      failed.push({ name: f.name, why: 'dieselbe Datei noch einmal' });
      continue;
    }
    const sheets = await sheetsOf(f).catch(() => null);
    if (!sheets) {
      failed.push({ name: f.name, why: typeof DecompressionStream === 'undefined' ? TOO_OLD : UNREADABLE });
      continue;
    }
    const year = /(?<!\d)20\d{2}(?!\d)/.exec(f.name)?.[0] ?? '';
    const called = (s: SheetText) => (sheets.length > 1 ? `${f.name}, ${s.name}` : f.name);
    const planned = (s: SheetText) => /(?<!\p{L})(?:soll|plan)(?!\p{L})/iu.test(s.name) && sheets.some((x) => /(?<!\p{L})ist(?!\p{L})/iu.test(x.name));
    const pieces: Piece[] = [];
    let label = '';
    let named = false;
    for (const s of sheets) {
      const read = readTimesheet(s.text, today, null);
      const inside = titledName(s.text);
      if (!read.shifts.length && !read.absent.length && !read.needsMonth && !read.unread.length) {
        label ||= inside;
        continue;
      }
      if (planned(s)) {
        failed.push({ name: called(s), why: 'der Plan, nicht die gearbeiteten Zeiten' });
        continue;
      }
      if (s.hidden) failed.push({ name: called(s), why: s.hidden === 1 ? 'eine ausgeblendete Zeile' : `${s.hidden} ausgeblendete Zeilen` });
      // the name of a sheet can be the person, the month for lines with nothing but the day, or anything else
      const person = titledName(ownWords(s.name));
      const month = monthIn(s.name) || (sheets.length > 1 && /^\s*(?:0?[1-9]|1[0-2])\s*$/.test(s.name) ? MONTHS[Number(s.name) - 1] : '');
      const other = person || month || inside || /^(?:tabelle|sheet|blatt|table)\s*\d*$/i.test(s.name) || s.text.includes(s.name) ? '' : s.name;
      named ||= !!person || !!inside || read.maybe.length > 0 || [...read.shifts, ...read.absent].some((x) => x.person);
      let text = [person && !inside ? `Name: ${person}` : '', month && (/\d{4}/.test(month) ? month : `${month} ${year}`.trim()), other, s.text].filter(Boolean).join('\n');
      let undated = readTimesheet(text, today, null).needsMonth;
      if (undated && monthIn(f.name)) {
        text = `${monthIn(f.name)}\n${text}`;
        undated = false;
      }
      pieces.push({ file: f.name, name: called(s), text, undated });
      const extra = moreColumns(s.text).filter((h) => sheets.length === 1 || !/^(?:be|an)merkung/i.test(h));
      const hoursOnly = read.unread.some((u) => u.why.startsWith('nur Stunden'));
      if (files.length === 1 && (extra.length || hoursOnly)) more = true;
      // without names the number says who it is, and so comes along
      const names = s.text.split('\n').some((l) => l.split('\t').some((c) => columnOf(c) === 'who'));
      for (const h of extra) if (names || !KEY.test(h)) lost.add(h);
    }
    if (!pieces.length) {
      failed.push({ name: f.name, why: 'keine Zeiten gefunden' });
      continue;
    }
    if (pieces.length > 1) more = false;
    // nothing but hours: also a matter of columns
    if (files.length === 1 && !pieces.some((p) => p.undated || ((r) => r.shifts.length + r.absent.length > 0)(readTimesheet(p.text, today, null)))) more = true;
    const own = ownWords(f.name);
    const known = titledName(own);
    sources.push({ name: f.name, pieces, above: named ? '' : label || known, own: named || label || known || files.length === 1 ? null : own });
  }
  // "Mitarbeiter 1" and "Mitarbeiter 2": the number belongs to the name
  const nameless = sources.filter((s) => s.own !== null);
  for (const s of nameless) {
    const others = nameless.filter((x) => x !== s && x.own === s.own);
    const alone = s.own || s.name.replace(/\.\w{2,5}$/, '').replace(/[_().-]+/g, ' ').replace(/\s+/g, ' ').trim();
    s.above = s.own && others.some((x) => numbersIn(x.name) !== numbersIn(s.name)) ? `${s.own} ${numbersIn(s.name)}`.trim() : alone;
  }
  const all = sources.flatMap((s) => s.pieces);
  const kept = all.length > 1 ? all.filter((p) => !p.undated) : all;
  for (const p of all) if (!kept.includes(p)) failed.push({ name: p.name, why: 'es steht nur der Tag dabei. Bitte den Monat in die Liste oder in den Namen der Datei schreiben' });
  for (const f of files.slice(MAX_FILES)) failed.push({ name: f.name, why: `höchstens ${MAX_FILES} Dateien auf einmal` });
  const above = new Map(sources.map((s) => [s.name, s.above]));
  return { text: kept.map((p, i) => (kept[i - 1]?.file !== p.file && above.get(p.file) ? `Name: ${above.get(p.file)}\n${p.text}` : p.text)).join('\n'), failed, more, lost: more ? [] : [...lost] };
}
