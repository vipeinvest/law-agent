/** Timesheets that people have as files, one for each person or month, made into one text for readTimesheet. */
import { isFirstName } from './first-names';
import { MONTH_WORD, readTimesheet, titledName } from './read-timesheet';
import { decodeText } from './read-text';
import { readXlsx, type SheetText } from './read-xlsx';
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
  return text.includes('\u0000') ? null : [{ name: '', text }];
}

/** "Stunden_Lena_Berger_2027.xlsx": what remains without the words for the list and the time it covers. */
const ownWords = (file: string) =>
  file
    .replace(/\.\w{2,5}$/, '')
    .replace(/[_.\-–+]+/g, ' ')
    .replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' ')
    .replace(/\d+/g, ' ')
    .replace(/(?<!\p{L})(?:\p{L}*(?:liste|zettel|aufzeichnung|nachweis|erfassung|blatt)(?:en)?|stunden|arbeitszeit(?:en)?|zeiten|kopie|copy|final|neu|von|vorlage|tabelle|mappe|book|kw)(?!\p{L})/giu, ' ')
    .split(/\s+/)
    .filter((w) => w && (!MONTH_WORD.test(w) || isFirstName(w)))
    .join(' ');

/** What a pasted list has no place for: a table with such a column is better assigned column by column. */
const MORE = /^(?:projekt|kostenstelle|kunde|auftrag|baustelle|notiz|tätigkeit|kommentar|beschreibung)/i;
const NOTE = /^(?:bemerkung|anmerkung)/i;
const HEADING = /^(?:datum|date|tag|name|mitarbeiter|beginn|von|start)/i;
const moreColumns = (text: string, note: boolean) => {
  const cells = text.split('\n', 30).map((l) => l.split(/[\t;]/).map((c) => c.replace(/"/g, '').trim()));
  return !!cells.find((row) => row.filter((c) => HEADING.test(c)).length > 1)?.some((c) => MORE.test(c) || (note && NOTE.test(c)));
};

/**
 * Sheets without times stay out. Whose times a file has is read from its sheets; where they do not say, from the name of the
 * file, and with several files that name stands above its times in any case.
 */
export async function textOfFiles(files: TimesheetFile[], today: ISODate): Promise<{ text: string; failed: Array<{ name: string; why: string }>; /** One table that holds more than times. */ more: boolean }> {
  const failed: Array<{ name: string; why: string }> = [];
  const parts: string[] = [];
  let more = false;
  for (const f of files.slice(0, MAX_FILES)) {
    const sheets = await sheetsOf(f).catch(() => null);
    if (!sheets) {
      failed.push({ name: f.name, why: typeof DecompressionStream === 'undefined' ? TOO_OLD : UNREADABLE });
      continue;
    }
    const year = /(?<!\d)20\d{2}(?!\d)/.exec(f.name)?.[0] ?? '';
    const used: string[] = [];
    let label = '';
    let named = false;
    for (const s of sheets) {
      const person = titledName(s.name.trim());
      const title = person ? `Name: ${person}` : /^(?:tabelle|sheet|blatt|table)\s*\d*$/i.test(s.name) ? '' : s.name;
      const read = readTimesheet(s.text, today, null);
      if (!read.shifts.length && !read.absent.length && !read.needsMonth) {
        label ||= titledName(s.text);
        continue;
      }
      named ||= !!person || !!titledName(s.text) || read.maybe.length > 0 || [...read.shifts, ...read.absent].some((x) => x.person);
      // the name of a sheet can be the month, for lines with nothing but the day, or the person
      used.push(`${title && !s.text.includes(person || title) ? `${person || /20\d{2}/.test(title) ? title : `${title} ${year}`.trim()}\n` : ''}${s.text}`);
    }
    if (!used.length) {
      failed.push({ name: f.name, why: 'keine Zeiten gefunden' });
      continue;
    }
    more ||= files.length === 1 && used.length === 1 && moreColumns(used[0], sheets.length === 1);
    const own = ownWords(f.name);
    const above = named ? '' : label ? `Name: ${label}` : titledName(own) || files.length > 1 ? `Name: ${titledName(own) || own || f.name}` : '';
    parts.push([above, ...used].filter(Boolean).join('\n'));
  }
  for (const f of files.slice(MAX_FILES)) failed.push({ name: f.name, why: `höchstens ${MAX_FILES} Dateien auf einmal` });
  return { text: parts.join('\n'), failed, more };
}
