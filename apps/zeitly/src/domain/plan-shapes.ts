import { explains } from './plan-codes';
import { readDate } from './read-text';
import { addDays, isoWeekday, weekStart } from './time';
import type { ISODate } from './types';
import { weekday, weekIn, weekOf } from './week-grid';

/** Plans as people draw them, brought into one shape: a line for each person, a column for each day, a table for each week. */
const RANGE = /\d{1,2}(?:[:.]\d{2})? ?(?:uhr|h)? ?(?:[-–—]|bis) ?\d{1,2}/i;
const TIMES = /(\d{1,2})(?:[:.](\d{2}))? ?(?:uhr|h)? ?(?:[-–—]|bis) ?(\d{1,2})(?:[:.](\d{2}))?/gi;
/** What may stand on a day of a plan. */
const DUTY = /^(?:\p{L}{1,3}\d{0,2}|frei|urlaub|krank(?:enstand)?|berufsschule|\d{1,2}(?:[.,]\d{1,2})?|[x✓✔–—/-]+)$/iu;
/** Headings of a timesheet or a list, not of people. */
const NO_PERSON = /^(?:von|bis|beginn|start|anfang|ende?|pausen?|kommen|gehen|stunden|std\.?|dauer|summe|gesamt|soll|ist|saldo|projekt|tätigkeit|kunde|ort|notiz|bemerkung(?:en)?|anmerkung(?:en)?|uhrzeit|(?:arbeits|öffnungs)?zeit(?:en)?|name|vorname|nachname|mitarbeiter(?:in|:in|innen)?|person(?:al)?|abteilung|bereich|team|funktion|rolle|vertrag|kürzel|art|typ|eintritt|austritt|führerschein)$/i;
/** "Nachtdienst", "Team Küche" above a table. */
const SHIFT = /(?:dienst|schicht|bereitschaft)$|^(?:team|gruppe|abteilung|bereich|standort|filiale)\b/i;
/** Headings of a column with names. */
const PERSONS = /^(?:name|vorname|nachname|mitarbeiter(?:in|:in|innen)?|person(?:al)?)$/i;
/** More lines are an export of something else. */
const MOST_LINES = 5000;
const filled = (c: string | undefined): string => c?.trim() ?? '';
/** What a line says, each once: a merged cell repeats its text. */
const wordsOf = (r: string[] | undefined) => [...new Set((r ?? []).map(filled).filter(Boolean))];

/** Said to whoever brings the plan. */
export class PlanProblem extends Error {}
const WHICH_WEEK = 'Im Plan steht nicht überall, für welche Woche er gilt. Bitte über jede Woche „KW 5“ oder zu den Tagen das Datum schreiben.';
const MONTHS_UNCLEAR = 'Über dem Plan stehen mehrere Monate. Bitte nur den stehen lassen, für den er gilt.';
const TWICE = 'In diesem Plan stehen zwei Pläne nebeneinander, oder zwischen den Tagen noch einmal Namen. Bitte untereinander einfügen, jeden mit seinen Überschriften.';
const MANY_COLUMNS = 'In diesem Plan stehen je Tag mehr als zwei Spalten mit Zeiten. Bitte alle Zeiten eines Tages in ein Feld schreiben, etwa „8-12 und 14-18“.';
const FROM_SUNDAY = 'Die Woche beginnt in diesem Plan am Sonntag. Bitte mit Montag beginnen oder zu den Tagen das Datum schreiben.';
const WRONG_DATES = 'Wochentage und Daten im Plan passen nicht zusammen. Bitte das Jahr und die Daten über den Spalten prüfen.';

const LABEL = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
/** What a heading says about its day. */
interface Head { weekday?: number; day?: number; month?: number; year?: number }
const HEAD = /^(?:(mo|di|mi|do|fr|sa|so)\p{L}*\.?,?\s*)?\(?(?:(\d{1,2})(?:\.\s?(\d{1,2})\.?\s?(\d{4}|\d{2})?|\.)?)?\)?$/iu;
function headOf(cell: string): Head | null {
  if (!cell || cell.length > 30) return null;
  const iso = /^(\d{4})-(\d\d)-(\d\d)$/.exec(cell);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const m = HEAD.exec(cell);
  const [name, day, month] = [m?.[1] ? weekday(cell.replace(/[\s\d.,()]+$/, '')) : 0, Number(m?.[2] ?? 0), Number(m?.[3] ?? 0)];
  if (!m || (m[1] && !name) || (!name && !day) || day > 31 || month > 12) return null;
  return { ...(name && { weekday: name }), ...(day && { day }), ...(month && { month }), ...(m[4] && { year: Number(m[4].length === 2 ? `20${m[4]}` : m[4]) }) };
}
const textOf = (h: Head) => [h.weekday && LABEL[h.weekday - 1], h.day && (h.month ? `${h.day}.${h.month}.${h.year ?? ''}` : `${h.day}.`)].filter(Boolean).join(' ');

const KW = /\b(?:kw|kalenderwoche|woche)\.? ?\d{1,2}(?![\d.])/i;
const MONTHS = ['jänner', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
const MONTH_NAMES = `(?:${MONTHS.join('|')}|januar|feber)`;
const MONTH = new RegExp(`(?<!\\p{L}|\\d\\. ?)(${MONTH_NAMES})(?!\\p{L})(?:\\D{0,3}(20\\d\\d))?`, 'giu');
/** When it was written, or is to be handed in. */
const WRITTEN = new RegExp(`(?<!\\p{L})(?:stand|erstellt|gedruckt|abgabe|geändert|bis ende)(?!\\p{L}):? ?(?:am |vom |bis )?(?:\\d{1,2}\\. ?)?(?:\\d{1,2}\\.)? ?(?:${MONTH_NAMES}(?!\\p{L}))? ?(?:20\\d\\d)?`, 'giu');
interface Month { month?: number; /** Of the first month, where there are two. */ year?: number; /** "März/April": the plan begins in the first one. */ until?: number; /** More than one, and nobody knows which. */ unclear?: boolean }
/** "Februar 2027", "02/2027" above the plan; "20. Jänner" is a day. */
function monthIn(title: string): Month {
  const all = [...title.matchAll(MONTH)].map((m) => ({ at: m.index, end: m.index + m[0].length, month: MONTHS.indexOf(m[1].toLowerCase().replace('januar', 'jänner').replace('feber', 'februar')) + 1, year: m[2] ? Number(m[2]) : undefined }));
  const [a, b] = all;
  if (all.length === 2 && b.month === (a.month % 12) + 1 && /^[\s–—/-]*(?:(?:bis|und|auf)\s*)?$/i.test(title.slice(a.end, b.at))) return { month: a.month, year: a.year ?? (b.year && b.year - (b.month < a.month ? 1 : 0)), until: b.month };
  const only = (some: typeof all) => (new Set(some.map((m) => m.month)).size === 1 ? { month: some[0].month, year: some.find((m) => m.year)?.year } : null);
  if (all.length) return only(all) ?? only(all.filter((m) => /(?:plan|für|monat)(?: den)?\s*$/i.test(title.slice(0, m.at)))) ?? only(all.filter((m) => m.year)) ?? { unclear: true };
  const both = /(?<![\d.])(0?[1-9]|1[0-2])[/.](20\d\d)(?!\d)/.exec(title);
  return both ? { month: Number(both[1]), year: Number(both[2]) } : {};
}
const near = (today: ISODate) => (a: ISODate, b: ISODate) => Math.abs(Date.parse(a) - Date.parse(today)) - Math.abs(Date.parse(b) - Date.parse(today));

/** The day of each heading, each later than the one before; null when they do not say. */
function datesOf(heads: Head[], title: Month, today: ISODate): ISODate[] | null {
  if (!heads.every((h) => h.day) || heads.length > 400) return null;
  // "26 … 30 1 … 30" below "Mai": the longer part is the month of the title
  let part = 0;
  const parts = heads.map((h, i) => (part += i && h.day! < heads[i - 1].day! ? 1 : 0));
  const size = (p: number) => parts.filter((x) => x === p).length;
  const longest = title.until ? 0 : parts.reduce((best, p) => (size(p) > size(best) ? p : best), 0);
  const begin = heads[0].month ?? (title.month && ((title.month - 1 - longest + 24) % 12) + 1);
  if (!begin) return null;
  let month = begin;
  const months = heads.map((h, i) => (month = h.month ?? (i && parts[i] > parts[i - 1] ? (month % 12) + 1 : month)));
  const now = Number(today.slice(0, 4));
  const own = heads[0].year ?? (title.until && title.year);
  const tries = (own ? [own] : title.year ? [title.year - 1, title.year] : [now - 1, now, now + 1]).flatMap((first) => {
    let year = first;
    const dates = heads.map((h, i) => readDate(`${h.day}.${months[i]}.${(year += i && months[i] < months[i - 1] ? 1 : 0)}`, 2000));
    return dates.every((d, i): d is ISODate => !!d && (!i || (d > dates[i - 1]! && d <= addDays(dates[i - 1]!, 6))) && (!heads[i].weekday || isoWeekday(d) === heads[i].weekday)) ? [dates as ISODate[]] : [];
  });
  // a plan for January may begin in December: most of its days are in the year of the title
  const inYear = (d: ISODate[]) => (own || !title.year ? 0 : d.filter((x) => x.startsWith(`${title.year}-`)).length);
  const best = tries.sort((a, b) => inYear(b) - inYear(a) || near(today)(a[0], b[0]))[0];
  return best && (own || !title.year || inYear(best)) ? best : null;
}
/** 0 0 0 1 1 1 for "Mo Di Mi Mo Di Mi". */
const weeksIn = (heads: Head[]): number[] => {
  let week = 0;
  return heads.map((h, i) => (week += i && h.weekday! <= heads[i - 1].weekday! ? 1 : 0));
};
type Dated = { dates: ISODate[]; guessed?: boolean } | null;
/** "Mo Di Mi Mo Di Mi" below "KW 5" and "KW 6", or below the first day. */
function datesByWeek(heads: Head[], title: string, month: Month, today: ISODate): Dated {
  if (!heads.every((h) => h.weekday)) return null;
  if (heads[0].weekday === 7 && heads.length > 1) return null;
  const weeks = weeksIn(heads);
  const count = weeks.at(-1)! + 1;
  const from = (monday: ISODate) => heads.map((h, i) => addDays(monday, 7 * weeks[i] + h.weekday! - 1));
  const said = [...title.matchAll(new RegExp(KW.source, 'gi'))].map((m) => ({ text: m[0], n: Number(/\d+$/.exec(m[0])![0]) }));
  // "KW 5-6" above "KW 5" and "KW 6": those next to the days count
  const numbers = said.length > count ? said.slice(-count) : said;
  // the first one of a year follows the 52nd or 53rd
  if (numbers.length > 1 && (numbers.length !== count || numbers.some(({ n }, i) => i && n !== numbers[i - 1].n + 1 && !(n === 1 && numbers[i - 1].n > 51)))) return null;
  // "KW 5" above ten days: the second half may be anything
  if (numbers.length === 1 && count > 1 && !/\bab (?:kw|kalenderwoche|woche)|(?:kw|woche)\.? ?\d{1,2} ?(?:[-–/+&]|und|bis)/i.test(title)) return null;
  if (numbers.length && month.month && numbers.every((x) => /^woche/i.test(x.text) && x.n < 7)) {
    // "Woche 1" below "Februar" is hardly the first one of the year
    const year = Number(today.slice(0, 4));
    const first = (month.year ? [month.year] : [year - 1, year, year + 1]).map((y) => `${y}-${String(month.month).padStart(2, '0')}-01`).sort(near(today))[0];
    return { dates: from(addDays(weekStart(first), 7 * (numbers[0].n - 1))), guessed: true };
  }
  // "1.2.2027" says the year as well
  const year = (/(?<![\d.])20\d\d(?!\d)/.exec(title) ?? /20\d\d(?!\d)/.exec(title))?.[0];
  if (numbers.length) return ((monday) => (monday ? { dates: from(monday) } : null))(weekOf([[`${numbers[0].text.replace(/ ?(\d+)$/, ' $1')}${year ? ` ${year}` : ''}`], ['', 'Mo', 'Di', 'Mi']], today));
  const day = /(?<![\d.])(\d{1,2})\. ?(\d{1,2})\.(?: ?(20\d\d))?/.exec(title);
  const first = day && datesOf([{ weekday: heads[0].weekday, day: Number(day[1]), month: Number(day[2]), year: Number(day[3] ?? year ?? 0) || undefined }], {}, today);
  return first ? { dates: from(weekStart(first[0])) } : null;
}
/** Without a month or a week: the next month whose days fall like this, or from next Monday on. */
function guess(heads: Head[], today: ISODate): Dated {
  if (!heads.every((h) => h.weekday && !h.month) || (heads[0].weekday === 7 && !heads[0].day)) return null;
  if (!heads.some((h) => h.day)) return ((weeks) => ({ dates: heads.map((h, i) => addDays(weekStart(today), 7 * (weeks[i] + 1) + h.weekday! - 1)), guessed: true }))(weeksIn(heads));
  const now = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1;
  for (let m = now; m < now + 12; m++) {
    const dates = datesOf(heads, { month: (m % 12) + 1, year: Math.floor(m / 12) }, today);
    if (dates && dates.at(-1)! >= today) return { dates, guessed: true };
  }
  return null;
}

/** One line of headings, or two, with the lines below it. */
interface Block { above: string[][]; names: string[]; first: number; cols: number[]; heads: Head[]; body: string[][] }
type Headings = Omit<Block, 'above' | 'body'> & { height: number };
/** One day after the other, and not the same hours for everybody. */
function inOrder(heads: Head[]): boolean {
  if (heads.every((h) => h.weekday)) return true;
  if (!heads.every((h) => h.day) || (heads.some((h) => h.month) && !heads.every((h) => h.month))) return false;
  return heads.every((h, i) => !i || ((step) => step > 0 && step <= 6)(h.day! - heads[i - 1].day!) || (h.day! <= 6 && heads[i - 1].day! > 22));
}
/** "M D M D F S S", from any of them on. */
function initials(cells: string[]): number[] | null {
  const n = cells.findLastIndex((c) => filled(c)) + 1;
  if (n < 7 || !cells.slice(0, n).every((c) => /^[mdfs]$/i.test(filled(c)))) return null;
  const from = [0, 1, 2, 3, 4, 5, 6].find((o) => cells.slice(0, n).every((c, i) => filled(c).toUpperCase() === 'MDMDFSS'[(o + i) % 7]));
  return from == null ? null : cells.map((_, i) => ((from + i) % 7) + 1);
}
/** The days this line names, together with the next one where the dates or the weekdays stand there. */
function headingsAt(lines: string[][], i: number, known?: Pick<Block, 'names'>): Headings | null {
  const r = lines[i];
  const own = r.map((c) => headOf(filled(c)));
  const first = own.findIndex((h, k) => h && (own[k + 1] || own[k + 2]));
  // letters of the weekdays above the numbers
  if (first < 0) {
    const from = r.findIndex((c) => filled(c));
    const letters = from < 0 ? null : initials(r.slice(from));
    const below = letters && lines[i + 1] ? headingsAt(lines, i + 1, known) : null;
    if (!letters || !below || below.cols[0] !== from || below.heads.some((h) => h.weekday)) return null;
    return { ...below, height: below.height + 1, heads: below.heads.map((h, k) => ({ weekday: letters[below.cols[k] - from], ...h })) };
  }
  const cols = [first];
  // a column with the sum of the week may stand between
  for (let k = first + 1; k < r.length && k - cols.at(-1)! <= 3; k++) if (own[k]) cols.push(k);
  let heads = cols.map((c) => own[c]!);
  if (cols.length < 3 || !inOrder(heads)) return null;
  // "Termin 1", "Termin 2" above the dates: this is somebody with their dates
  let list = i - 1;
  while (list >= 0 && cols.every((c) => headOf(filled(lines[list][c])))) list--;
  const over = new Set(cols.map((c) => filled(lines[list]?.[c])).filter((c) => /\p{L}{2}/u.test(c) && !headOf(c) && !KW.test(c) && !monthIn(c).month));
  if (over.size >= Math.max(2, cols.length - 1)) return null;
  let names = r.slice(0, first).map(filled);
  const numbers = heads.every((h) => !h.weekday && !h.month);
  // numbers alone may count anything, such as the hours of somebody
  if (numbers && (known ? names.join() !== known.names.join() : cols.length < 7 || names.some((c) => /\p{L}{2}\S* \p{L}{2}/u.test(c)))) return null;
  let height = 1;
  const next = lines[i + 1];
  if (next && !next.slice(0, first).some((c) => /\p{L}{2}\S* \p{L}{2}/u.test(c))) {
    const other = cols.map((c) => headOf(filled(next[c])));
    const span = initials(next.slice(first, cols.at(-1)! + 1));
    const more = other.every((h): h is Head => !!h) && inOrder(other) && other.some((h, k) => (h.weekday && !heads[k].weekday) || (h.day && !heads[k].day)) ? other : span && numbers ? cols.map((c) => ({ weekday: span[c - first] })) : null;
    if (more) {
      heads = heads.map((h, k) => ({ ...more[k], ...h }));
      names = names.map((c, k) => c || filled(next[k]));
      height = 2;
    }
  }
  return { names, first, cols, heads, height };
}
const isWide = (heads: Head[]) => heads.length > 7 || (heads.every((h) => h.weekday) && weeksIn(heads).at(-1)! > 0) || (heads.length > 5 && heads.every((h) => h.day && !h.weekday));
/** Says which week or month it is. */
const isTitle = (r: string[]) => {
  const all = r.map(filled).filter(Boolean);
  const words = wordsOf(r);
  // "Mai Linh;F;F;F" is somebody
  if (!words.length || words.length > 4 || (words.length > 1 && all.length > words.length)) return false;
  if (!KW.test(words[0]) && words.slice(1).some((w) => /^(?:\p{L}{1,2}\d?|frei|urlaub|krank)$/iu.test(w))) return false;
  const text = words.join(' ');
  return (KW.test(text) || /\d{1,2}\. ?\d{1,2}\./.test(text) || !!monthIn(text).month) && !RANGE.test(text.replace(/\d{1,2}\. ?\d{0,2}\.?|20\d\d/g, '').replace(new RegExp(KW.source, 'i'), ''));
};
function blocksOf(lines: string[][]): Block[] {
  const blocks: Block[] = [];
  let open: string[][] = [];
  const working = new Set(lines.filter((r) => wordsOf(r).length > 1).map((r) => wordsOf(r)[0].toLowerCase()));
  for (let i = 0; i < lines.length; i++) {
    const h = blocks.length || i < 12 ? headingsAt(lines, i, blocks[0]) : null;
    if (!h) {
      open.push(lines[i]);
      continue;
    }
    let from = blocks.length ? open.length : 0;
    if (blocks.length) {
      // the titles right above belong to these days: "KW 6", "Standort Graz"
      from = open.length;
      for (let k = open.length - 1; k >= Math.max(0, open.length - 5) && (isTitle(open[k]) || wordsOf(open[k]).length < 2); k--) if (isTitle(open[k])) from = k;
      // and the name of a team above them, which is nobody with a line of their own
      const team = (k: number) => k >= 0 && wordsOf(open[k]).length === 1 && /\p{L}{2}/u.test(wordsOf(open[k])[0]) && !working.has(wordsOf(open[k])[0].toLowerCase());
      let k = from - 1;
      while (k >= 0 && !wordsOf(open[k]).length) k--;
      if (team(k) && (from < open.length || k < from - 1 || SHIFT.test(wordsOf(open[k])[0]) || (k > 0 && !wordsOf(open[k - 1]).length))) from = k;
      blocks.at(-1)!.body = open.slice(0, from);
    }
    const { height, ...rest } = h;
    blocks.push({ ...rest, above: open.slice(from), body: [] });
    open = [];
    i += height - 1;
  }
  if (blocks.length) blocks.at(-1)!.body = open;
  // dates in every line, and nobody below them: a list
  return blocks.length > 2 && blocks.filter((b) => !b.body.some((r) => wordsOf(r).length)).length * 2 > blocks.length ? [] : blocks;
}

const minutes = (h: string, m: string | undefined) => Number(h) * 60 + Number(m ?? 0);
/** When the times of a cell begin and end; past midnight counts on. */
const spanOf = (c: string) => {
  const all = [...c.matchAll(TIMES)].map((m) => ((from, to) => ({ from, to: to <= from ? to + 1440 : to }))(minutes(m[1], m[2]), minutes(m[3], m[4])));
  return all.length ? { from: all[0].from, to: all.at(-1)!.to } : null;
};
/** Two lines for somebody with split days: the second one has only times, each after those above it. */
function inOneLine(lines: string[][], joined: string[]): string[][] {
  const out: string[][] = [];
  let days: { first: number; cols: number[] } | null = null;
  let begin = 0;
  for (let i = 0; i < lines.length; i++) {
    const h: Headings | null = days || i < 12 ? headingsAt(lines, i, days ? { names: lines[begin].slice(0, days.first).map(filled) } : undefined) : null;
    const week: ReturnType<typeof weekIn> = h ? null : weekIn(lines[i]);
    if (h || week) {
      days = h ?? { first: week!.first, cols: week!.days.map((_, k) => week!.first + k) };
      begin = i;
      out.push(...lines.slice(i, i + (h?.height ?? 1)));
      i += (h?.height ?? 1) - 1;
      continue;
    }
    const [r, above] = [lines[i], out.at(-1)];
    if (days && above && above !== lines[begin] && isSecond(above, r, days)) {
      const name = wordsOf(above.slice(0, days.first)).join(' ');
      if (!r.slice(0, days.first).some(filled) && !joined.includes(name)) joined.push(name);
      out[out.length - 1] = above.map((c, k) => (days!.cols.includes(k) && filled(r[k]) ? (filled(c) ? `${filled(c)} und ${filled(r[k])}` : filled(r[k])) : c));
    }
    else out.push(r);
  }
  return out;
}
function isSecond(above: string[], r: string[], { first, cols }: { first: number; cols: number[] }): boolean {
  const name = (l: string[]) => l.slice(0, first).map(filled).join('\n').trim();
  if (!name(above) || (name(r) && name(r) !== name(above))) return false;
  const own = cols.map((c) => filled(r[c]));
  if (!own.some(Boolean) || !own.every((c) => !c || (RANGE.test(c) && !/[=:] ?\p{L}|\p{L} ?[=:]/u.test(c)))) return false;
  const both = cols.filter((_, k) => own[k]).filter((c) => filled(above[c]));
  // without a gap it is somebody else, who comes when the first one goes
  const gap = 30;
  return both.length > 0 && both.every((c) => ((a, b) => !!a && !!b && b.from >= a.to + gap)(spanOf(filled(above[c])), spanOf(filled(r[c]))));
}

/** The days of the next week in a column further right, with the names of that week: one below the other. */
function daysApart(lines: string[][]): string[][] {
  const dayAt = (r: string[], c: number) => ((h) => (h && (h.weekday || h.month) ? h : null))(headOf(filled(r[c])));
  const from = [0, 1].find((c) => lines.filter((r) => dayAt(r, c)).length > 2);
  const rows = from == null ? [] : lines.filter((r) => dayAt(r, from));
  const top = rows.length ? lines.indexOf(rows[0]) - 1 : -1;
  if (from == null || top < 0) return lines;
  const width = Math.max(...rows.map((r) => r.length));
  const cut = Array.from({ length: width }, (_, c) => c).find((c) => c > from + 1 && !dayAt(rows[0], c - 1) && lines[top].slice(from + 1, c).some((x) => /\p{L}{2}/u.test(x)) && new Set(rows.filter((r) => dayAt(r, c)).map((r) => filled(r[c]))).size > 2);
  if (!cut) return lines;
  const part = (a: number, b?: number) => lines.map((r) => r.slice(a, b)).filter((r) => wordsOf(r).length);
  return [...part(0, cut), ...daysApart(part(cut))];
}
/** "Anna", "Bert" as headings and the days below each other: the other way round. */
function turned(given: string[][]): string[][] {
  if (given.slice(0, 12).some((l, i) => weekIn(l) || headingsAt(given, i))) return given;
  const lines = daysApart(given);
  for (const k of [0, 1]) {
    const head = (i: number, j = k) => headOf(filled(lines[i]?.[j]));
    const label = (r: string[]) => wordsOf(r).length === 1 && KW.test(wordsOf(r)[0]);
    const from = lines.slice(0, 12).findIndex((_, i) => head(i) && [1, 2, 3, 4].filter((n) => head(i + n)).length > 1);
    if (from < 1) continue;
    const top = from > 1 && label(lines[from - 1]) ? from - 2 : from - 1;
    const isName = (c: string) => /\p{L}{2}/u.test(c) && !NO_PERSON.test(c) && !RANGE.test(c) && !headOf(c);
    const second = /^(?:datum|tag|wochentag|spalte \d+)?$/i.test(filled(lines[top][k + 1])) && !!head(from, k + 1);
    const begin = k + (second ? 2 : 1);
    interface Part { names: Map<number, string>; days: Array<{ head: Head; r: string[] }> }
    const namesIn = (r: string[]): Map<number, string> => {
      const seen = new Map<string, number>();
      return new Map(r.flatMap((c, j) => {
        if (j < begin || !filled(c)) return [];
        // the same name twice: two people
        const nth = (seen.get(filled(c)) ?? 0) + 1;
        seen.set(filled(c), nth);
        return [[j, nth > 1 ? `${filled(c)}\n${nth}` : filled(c)] as const];
      }));
    };
    const parts: Part[] = [{ names: namesIn(lines[top]), days: [] }];
    const labels: string[] = top < from - 1 ? [KW.exec(wordsOf(lines[from - 1])[0])![0]] : [];
    let [last, wrong] = [from, false];
    const join = (day: string[], r: string[], names: Iterable<number>) => {
      // what overlaps is left for somebody to read
      for (const j of names) if (filled(r[j])) day[j] = !filled(day[j]) ? filled(r[j]) : `${filled(day[j])}${((a, b) => a && b && b.from >= a.to)(spanOf(day[j]), spanOf(r[j])) ? ' und ' : ' / '}${filled(r[j])}`;
    };
    const everybody = new Set(parts[0].names.values());
    const others: Array<{ i: number; r: string[] }> = [];
    for (let i = from; i < lines.length && i - last < 4; i++) {
      const r = lines[i];
      const part = parts.at(-1)!;
      if (head(i) && (k === 0 || !filled(r[0]) || headOf(filled(r[0])) || KW.test(r[0])) && (!second || head(i, k + 1))) {
        const day = { ...head(i), ...(second && head(i, k + 1)) };
        // a merged cell names the day twice
        if (part.days.length && textOf(part.days.at(-1)!.head) === textOf(day)) join(part.days.at(-1)!.r, r, part.names.keys());
        else part.days.push({ head: day, r: [...r] });
        last = i;
        if (part.days.length > 400) wrong = true;
      } else if (!wordsOf(r).length) continue;
      else if (label(r)) labels.push(KW.exec(wordsOf(r)[0])![0]);
      else if (r.some((c, j) => j >= begin && isName(filled(c)) && (!DUTY.test(filled(c)) || everybody.has(filled(c)))) && r.every((c, j) => j < begin || !filled(c) || isName(filled(c))) && (head(i + 1) || (head(i + 2) && label(lines[i + 1])))) {
        if (KW.test(filled(r[k]))) labels.push(KW.exec(filled(r[k]))![0]);
        parts.push({ names: namesIn(r), days: [] });
      } else if (!filled(r[k]) && part.days.length && r.some((c, j) => part.names.has(j) && RANGE.test(filled(c)))) {
        join(part.days.at(-1)!.r, r, part.names.keys());
      } else if (!/^(?:summe|gesamt|stunden|std\.?|soll|ist|saldo)/i.test(filled(r[k]))) others.push({ i, r });
      if (wrong) break;
    }
    const days = parts.flatMap((p) => p.days);
    const heads = days.map((d) => d.head);
    // numbers alone may count anything, and days of birth are no days of a plan
    if (wrong || !heads.every((h) => h.weekday || h.month) || (!heads.every((h) => h.weekday) && !datesOf(heads, {}, '2000-01-01') && !datesOf(heads, {}, `${heads[0].year ?? 2026}-06-01`))) continue;
    const people = [...new Set(parts.flatMap((p) => [...p.names.values()]))];
    const cells = people.flatMap((name) => parts.flatMap((p) => [...p.names].filter(([, n]) => n === name).flatMap(([j]) => p.days.map((d) => filled(d.r[j]))))).filter(Boolean);
    if (!people.length || people.some((name) => !isName(name.split('\n')[0])) || !cells.length || cells.filter((c) => RANGE.test(c) || DUTY.test(c)).length * 2 <= cells.length) continue;
    const corner = filled(lines[top][k]);
    return [
      ...lines.slice(0, top),
      ...(KW.test(corner) ? [[corner]] : []),
      ...(labels.length ? [[labels.join(' ')]] : []),
      ['Name', ...heads.map(textOf)],
      ...people.map((name) => [name.split('\n')[0], ...parts.flatMap((p) => ((j) => p.days.map((d) => (j == null ? '' : filled(d.r[j]))))([...p.names].find(([, n]) => n === name)?.[0]))]),
      ...others.filter((x) => x.i < last).map((x) => x.r),
      // sums per person say nothing any more
      ...lines.slice(last + 1).filter((r) => !/^(?:summe|gesamt|stunden|std\.?|soll|ist|saldo)/i.test(filled(r[k]))),
    ];
  }
  return lines;
}

/** Two weeks next to each other, each with a column for the names: one below the other. */
function sideBySide(lines: string[][]): string[][] {
  for (let i = 0; i < Math.min(lines.length, 12); i++) {
    const own = lines[i].map((c) => headOf(filled(c)));
    const first = own.findIndex((h, k) => h && own[k + 1] && own[k + 2]);
    if (first < 1) continue;
    const name = filled(lines[i][first - 1]);
    const people = new Set(lines.slice(i + 1).map((r) => filled(r[first - 1])).filter((c) => /\p{L}{2}/u.test(c)));
    const cut = lines[i].findIndex((c, k) => {
      if (k <= first + 2 || own[k] || !own[k + 1] || !own[k + 2]) return false;
      const head = filled(c);
      if (name && head === name) return true;
      const cells = lines.slice(i + 1).map((r) => filled(r[k])).filter(Boolean);
      const again = cells.some((x) => people.has(x));
      if (!again && cells.filter((x) => /\p{L}{2}/u.test(x) && !RANGE.test(x) && (!DUTY.test(x) || /^\p{Lu}\p{Ll}{2}$/u.test(x))).length * 2 <= cells.length) return false;
      if (!head || KW.test(head) || PERSONS.test(head)) return true;
      if (NO_PERSON.test(head)) return false;
      // "Küche" and "Service" for the same days; "Vertretung" may be anything
      const days = (a: number) => own.slice(a, a + 3).map((h) => h && textOf(h)).join();
      if (again || days(first) !== days(k + 1)) throw new PlanProblem(TWICE);
      return true;
    });
    if (cut < 0) return lines;
    // the columns before the name, such as the number, stand there again
    const from = cut - (first - 1) >= first && lines[i].slice(0, first).every((c, k) => filled(c) === filled(lines[i][cut - (first - 1) + k])) ? cut - (first - 1) : cut;
    const part = (a: number, b?: number) => lines.map((r) => r.slice(a, b)).filter((r) => wordsOf(r).length);
    return [...part(0, from), ...sideBySide(part(from))];
  }
  return lines;
}
/** "Mo", "", "Di", "": two columns for each day, such as morning and afternoon, or early and late with a cross. */
function doubleDays(lines: string[][]): string[][] {
  // a merged cell names the day twice
  const daysOf = (r: string[]) => r.flatMap((c, k) => (headOf(filled(c)) && filled(c) !== filled(r[k - 1]) ? [k] : []));
  const at = lines.slice(0, 12).findIndex((r) => {
    const own = r.map((c) => headOf(filled(c)));
    const first = own.findIndex(Boolean);
    const days = daysOf(r);
    return first >= 0 && days.length > 2 && days.every((k, n) => (!n || k - days[n - 1] < 5) && (!filled(r[k + 1]) || filled(r[k + 1]) === filled(r[k]))) && inOrder(days.map((k) => own[k]!));
  });
  if (at < 0) return lines;
  const first = lines[at].findIndex((c) => headOf(filled(c)));
  const days = daysOf(lines[at]);
  const end = days.at(-1)! + 2;
  const below = lines[at + 1] ?? [];
  const words = [filled(below[first]), filled(below[first + 1])];
  const named = !below.slice(0, first).some(filled) && words.every((w) => /^\p{L}{1,12}\.?$/u.test(w) && !/^[xuk]$/i.test(w)) && words[0] !== words[1] && days.every((k) => filled(below[k]) === words[0] && filled(below[k + 1]) === words[1]);
  const body = lines.slice(at + (named ? 2 : 1));
  // a column for hours or remarks is no second part of the day
  const isPart = (c: string) => RANGE.test(c) || (named && /^[x✓✔]$/i.test(c));
  if (!body.some((r) => days.some((k) => isPart(filled(r[k + 1]))))) return lines;
  if (body.some((r) => days.some((k, n) => Array.from({ length: (days[n + 1] ?? k + 2) - k - 2 }, (_, x) => k + 2 + x).some((c) => !filled(lines[at][c]) && RANGE.test(filled(r[c])))))) throw new PlanProblem(MANY_COLUMNS);
  const merge = (r: string[], cell: (k: number) => string) => [...Array.from({ length: first }, (_, i) => r[i] ?? ''), ...days.map(cell), ...r.slice(end)];
  const cellOf = (r: string[]) => (k: number) => {
    const [a, b] = [0, 1].map((n) => ((c) => (named && /^[x✓✔]$/i.test(c) ? words[n] : n && !isPart(c) ? '' : c))(filled(r[k + n])));
    if (!a || !b || a === b) return a || b;
    return ((x, y) => (x && y && y.from >= x.to) || (named && !x && !y))(spanOf(a), spanOf(b)) ? `${a} und ${b}` : `${a} / ${b}`;
  };
  return [...lines.slice(0, at), merge(lines[at], (k) => filled(lines[at][k])), ...body.map((r) => (wordsOf(r).length > 1 || isPart(wordsOf(r)[0] ?? '') ? merge(r, cellOf(r)) : r))];
}

/** In one shape; `joined` gets those to whom a line without a name was given. */
export function straighten(lines: string[][], joined: string[] = []): string[][] {
  if (lines.length > MOST_LINES) return lines;
  // names that a file without headings got
  const plain = lines.map((r) => (r.some((c) => EMPTY.test(c)) ? r.map((c) => (EMPTY.test(c) ? '' : c)) : r));
  return inOneLine(doubleDays(turned(sideBySide(plain))), joined);
}
const EMPTY = /^Spalte \d+$/;

export interface WeekLines { monday: ISODate; /** With all its seven days. */ full: boolean; /** Nothing in the plan says which week it is. */ guessed?: boolean; lines: string[][] }
const nameOf = (r: string[], first: number) => r.slice(0, first).map(filled).join('\n').trim().toLowerCase();

/** The weeks of a plan for more than one, such as that of a month; empty when there is only one, or nothing to split. A single one only where its days have no more than a date, and lack the weekday. */
export function weeksOf(lines: string[][], today: ISODate): WeekLines[] {
  if (lines.length > MOST_LINES) return [];
  const blocks = blocksOf(lines);
  const bare = blocks.length === 1 && blocks[0].heads.every((h, i, all) => !h.weekday && h.month && (!i || h.day === all[i - 1].day! + 1 || h.day === 1));
  if (!blocks.length || (blocks.length === 1 && !bare && !isWide(blocks[0].heads))) return [];
  const people = (b: Block) => new Set(b.body.filter((r) => b.cols.some((c) => filled(r[c]))).map((r) => nameOf(r, b.first)).filter(Boolean));
  const again = (a: Block, b: Block) => ((x, y) => [...y].filter((n) => x.has(n)).length * 2 > Math.min(x.size, y.size))(people(a), people(b));
  const dated = dateBlocks(blocks, today, again);
  if (!dated || new Set(dated.flatMap((d) => d.dates.map(weekStart))).size < (bare ? 1 : 2)) return [];
  return assemble(blocks, dated);
}

function dateBlocks(blocks: Block[], today: ISODate, again: (a: Block, b: Block) => boolean): Array<NonNullable<Dated>> | null {
  let month: Month = {};
  let second = false;
  let near = today;
  const own = blocks.map((b, i): Dated | 'wrong' => {
    // the week may stand in the corner, above the names
    const title = [...b.above, b.names].flatMap(wordsOf).join(' ').replace(WRITTEN, ' ');
    const said = monthIn(title);
    const before = blocks[i - 1];
    const plain = b.heads.every((h) => h.day && !h.month) && (!before || before.heads.every((h) => h.day && !h.month));
    const over = b.heads.some((h, k) => k && h.day! < b.heads[k - 1].day!);
    // "März" above the 15th, right after the 14th of February: hardly a title
    if (plain && before && said.month && month.month && said.month !== month.month && b.heads[0].day! > 1 && b.heads[0].day === before.heads.at(-1)!.day! + 1) throw new PlanProblem(MONTHS_UNCLEAR);
    if (said.month || said.unclear) [month, second] = [said, false];
    else if (plain && before && month.month && !over && b.heads[0].day! <= before.heads.at(-1)!.day! && (month.until || (b.heads[0].day! < before.heads[0].day! && before.heads.at(-1)!.day! > 27))) {
      // it begins again: the next month
      if (second) throw new PlanProblem(MONTHS_UNCLEAR);
      const next = (month.month % 12) + 1;
      [month, second] = [{ month: next, year: month.year && month.year + (next === 1 ? 1 : 0) }, true];
    }
    if (over) second = true;
    if (plain && month.until && !second && i === blocks.length - 1 && !b.heads.some((h) => h.weekday)) throw new PlanProblem(MONTHS_UNCLEAR);
    // a form for 31 days in a shorter month
    for (let cut = 0; cut < 4 && (!cut || b.body.every((r) => !filled(r[b.cols[b.cols.length - cut]]))); cut++) {
      const dates = datesOf(b.heads.slice(0, b.heads.length - cut), month, near);
      if (!dates) continue;
      // the dates of another year stand there still
      if (i && near !== today && Math.abs(Date.parse(dates[0]) - Date.parse(near)) > 150 * 86_400_000) return 'wrong';
      b.cols = b.cols.slice(0, dates.length);
      b.heads = b.heads.slice(0, dates.length);
      near = dates[0];
      return { dates };
    }
    if (b.heads.some((h) => h.day)) return b.heads.every((h) => h.weekday && h.day) && (b.heads.some((h) => h.month) || month.month) ? 'wrong' : null;
    return datesByWeek(b.heads, title, month, today);
  });
  const dated = own.map((d) => (d === 'wrong' ? null : d));
  const weeks = new Set(dated.flatMap((d) => d?.dates.map(weekStart) ?? []));
  const unclear = (i: number): never => {
    if (own[i] === 'wrong') throw new PlanProblem(WRONG_DATES);
    throw new PlanProblem(blocks[i].heads[0].weekday === 7 ? FROM_SUNDAY : WHICH_WEEK);
  };
  // "Nachtdienst" above the second table
  const label = (b: Block) => b.above.filter((r) => wordsOf(r).length === 1 && !isTitle(r)).flat().map(filled).filter(Boolean).join();
  const other = (i: number) => i > 0 && !!label(blocks[i]) && label(blocks[i]) !== label(blocks[i - 1]) && !/woche/i.test(label(blocks[i]));
  if (!weeks.size) {
    // numbers alone without a month are no plan
    if (month.unclear && blocks.some((b) => isWide(b.heads) && !b.heads.some((h) => h.month))) throw new PlanProblem(MONTHS_UNCLEAR);
    const wide = blocks.findIndex((b) => isWide(b.heads));
    if (!blocks.every((b) => b.heads.every((h) => h.weekday))) return null;
    if (own.includes('wrong') && wide >= 0) return unclear(own.indexOf('wrong'));
    if (wide >= 0 && (blocks[wide].heads[0].weekday === 7 || KW.test(blocks[wide].above.flat().join(' ')))) return unclear(wide);
    if (blocks.length === 1) return [guess(blocks[0].heads, today)].flatMap((g) => g ?? []);
    // the same people again below the same heading: the next week
    if (wide >= 0 || blocks.some((b, i) => b.heads.some((h) => h.day) || KW.test(b.above.flat().join(' ')) || (i && (other(i) || b.names.join() !== blocks[0].names.join() || !again(blocks[i - 1], b))))) return null;
    return blocks.map((b, i) => ({ dates: guess(b.heads, today)!.dates.map((d) => addDays(d, 7 * i)), guessed: true }));
  }
  // "Bereitschaft" with the same people is another table for the same days, "Name" once more is not
  const next = (i: number) => i > 0 && !other(i) && (blocks[i].names.join() === blocks[i - 1].names.join() || /\d/.test(blocks[i].names.join())) && again(blocks[i - 1], blocks[i]);
  const open = dated.findIndex((d, i) => !d && own[i] !== 'wrong' && next(i));
  if (open >= 0) return unclear(open);
  // wrong dates of the same week do no harm
  const wrong = blocks.findIndex((b, i) => own[i] === 'wrong' && !weeks.has(((d) => (d ? weekStart(d[0]) : ''))(datesOf(b.heads.map((h) => ({ ...h, weekday: undefined })), month, near))));
  if (wrong >= 0) return unclear(wrong);
  // one week in several tables is read as it stands
  if (weeks.size < 2 && dated.some((d, i) => !d && !isWide(blocks[i].heads))) return null;
  return dated.map((d, i) => {
    if (d) return d;
    // "Service" below "Küche" in the same week says it only once
    const before = dated[i - 1];
    const same = before && own[i] !== 'wrong' && !isWide(blocks[i].heads) && !isWide(blocks[i - 1].heads) && blocks[i].heads.every((h) => h.weekday && !h.day);
    if (!same) return unclear(i);
    const first = weekStart(before.dates[0]);
    return (dated[i] = { ...before, dates: blocks[i].heads.map((h) => addDays(first, h.weekday! - 1)) });
  });
}

function assemble(blocks: Block[], dated: Array<NonNullable<Dated>>): WeekLines[] {
  const used = new Set(blocks.flatMap((b) => b.body.flatMap((r) => b.cols.map((c) => filled(r[c]).toUpperCase()))).filter(Boolean));
  const legend = new Set<string>();
  const explained = (cells: string[]) => {
    if (!cells.some(filled) || !explains(cells)?.some((code) => used.has(code.toUpperCase()))) return false;
    legend.add(wordsOf(cells).length === cells.filter(filled).length ? wordsOf(cells).join(' | ') : cells.map(filled).filter(Boolean).join(' | '));
    return true;
  };
  const width = blocks[0].first;
  const fit = (cells: string[]) => Array.from({ length: width }, (_, i) => cells[i] ?? '');
  const parts = blocks.map((b) => ({
    ...b,
    above: b.above.filter((r) => !explained(r)),
    body: b.body.filter((r) => !explained(r)).map((r) => (explained(r.slice(b.cols.at(-1)! + 1)), { name: fit(r.slice(0, b.first)), cells: b.cols.map((c) => r[c] ?? '') })),
  }));
  const mondays = [...new Set(dated.flatMap((d) => d.dates.map(weekStart)))].sort();
  return mondays.map((monday) => {
    const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
    const pieces = parts.flatMap((p, i) => ((at) => (at.some((c) => c >= 0) ? [{ p, at }] : []))(week.map((d) => dated[i].dates.indexOf(d))));
    const rows: Array<{ name: string[]; days: string[]; has: boolean[] }> = [];
    pieces.forEach(({ p, at }, n) => {
      const has = at.map((c) => c >= 0);
      const left = p.body.map((r) => ({ name: r.name, days: at.map((c) => (c < 0 ? '' : (r.cells[c] ?? ''))), has })).filter((r) => {
        // the week goes over the end of the month: the rest of its days
        const key = nameOf(r.name, width);
        const before = n && key ? rows.find((x) => nameOf(x.name, width) === key && x.has.every((h, k) => !h || !has[k])) : undefined;
        if (!before) return true;
        before.days = before.days.map((d, k) => (has[k] ? r.days[k] : d));
        before.has = before.has.map((h, k) => h || has[k]);
        return false;
      });
      const team = nameOf(p.names, width) !== nameOf(pieces[0].p.names, width);
      if (n && left.some((r) => r.name.some(filled))) {
        for (const r of p.above) if (!isTitle(r) && wordsOf(r).length === 1) rows.push({ name: fit(wordsOf(r)), days: week.map(() => ''), has: week.map(() => true) });
        if (team) rows.push({ name: fit(p.names), days: [...LABEL], has: week.map(() => true) });
      }
      rows.push(...left.filter((r) => !n || r.name.some(filled) || r.days.some(filled)));
    });
    const top = pieces[0].p;
    return {
      monday,
      full: week.every((d) => dated.some((x) => x.dates.includes(d))) || pieces.every(({ p }) => !isWide(p.heads)),
      ...(dated.some((d) => d.guessed) && { guessed: true }),
      lines: [...top.above, [...fit(top.names), ...week.map((d, i) => `${LABEL[i]} ${Number(d.slice(8))}.${Number(d.slice(5, 7))}.${d.slice(0, 4)}`)], ...rows.map((r) => [...r.name, ...r.days]), ...[...legend].map((l) => [l])],
    };
  });
}
