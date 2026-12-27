/**
 * Reads a timesheet the way people have it, as text copied from a spreadsheet, a chat or a note. What cannot be read is
 * named, never left out in silence: the result is shown to somebody who relies on it.
 */
import { isFirstName } from './first-names';
import { parseCsv, parseDate, parseEndTime, parseTime } from './read-text';
import { addDays, isoDateFromYMD } from './time';
import type { ISODate } from './types';

export interface ListedShift {
  person: string;
  date: ISODate;
  start: string;
  end: string;
  /** null: the list says nothing about a break. */
  breakMinutes: number | null;
}
export interface UnreadLine {
  text: string;
  why: string;
}
export interface ReadSheet {
  shifts: ListedShift[];
  /** Whole days with vacation or sick leave. */
  absent: Array<{ person: string; date: ISODate }>;
  unread: UnreadLine[];
  /** The lines only have the number of the day, and no heading says which month it is. */
  needsMonth: boolean;
  /** No names, and the lines of a day overlap: probably the list of several people. */
  mixed: boolean;
}

export const MAX_LINES = 20_000;
const MAX_LINE = 2_000;

const MONTH = /(?<!\p{L})(j[äa]nner|januar|feb(?:er|ruar)|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember|(?:jän|jan|feb|mär|mrz|apr|jun|jul|aug|sept?|okt|nov|dez)(?=\.?\s*\d))(?!\p{L})/iu;
const MONTH_YEAR = new RegExp(`${MONTH.source}\\.?\\s*(20\\d{2})`, 'iu');
/** After the number of a day also short: "2. Nov". */
const MONTH_WORD = /^(?:j[äa]n(?:ner|uar)?|feb(?:er|ruar)?|m[äa]e?rz?|mrz|apr(?:il)?|mai|juni?|juli?|aug(?:ust)?|sept?(?:ember)?|okt(?:ober)?|nov(?:ember)?|dez(?:ember)?)$/i;
const MONTH_STARTS = ['j', 'f', 'm', 'ap', 'mai', 'jun', 'jul', 'au', 's', 'o', 'n', 'd'];
const monthNo = (name: string) => ((n) => (/^j[aä]n/.test(n) ? 1 : /^m(ä|ae|a)?rz?$/.test(n) ? 3 : MONTH_STARTS.findIndex((x, i) => i !== 0 && i !== 2 && n.startsWith(x)) + 1))(name.toLowerCase());
const WEEKDAY = /^(?:(?:mo|di|mi|do|fr|sa|so)(?:\.|(?=[\s,]|$))|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|sonnabend)[\s,.]*/i;
const TOTAL = /^(?:summe|gesamt|total|übertrag|saldo)(?!\p{L})/iu;
const WEEK = /^(?:soll|ist|woche|kw)(?!\p{L})/iu;
const WHO = /^(?:mitarbeiter(?:[:*/]?in)?|(?:dienst|arbeit)nehmer(?:[:*/]?in)?|(?:vor- und )?(?:nach|zu)?name|person)(?!\p{L})\s*:?\s*/iu;
const AWAY = /^(?:urlaub|krank(?:enstand|meldung)?|zeitausgleich|za|pflege(?:urlaub|freistellung)|sonderurlaub|betriebsurlaub)$/i;
const AWAY_WORD = /(?<!\p{L})(?:urlaub|krank(?:enstand)?|zeitausgleich|pflegeurlaub|pflegefreistellung|sonderurlaub|betriebsurlaub)(?!\p{L})/iu;
const NOTHING = /^[-–—\s]*$/;

type Column = 'date' | 'who' | 'from' | 'to' | 'span' | 'break' | 'breakFrom' | 'breakTo' | 'total';
function columnOf(heading: string): Column | null {
  const h = heading.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/(^|[^\p{L}])(soll|plan|geplant)($|[^\p{L}])/u.test(h)) return null;
  const from = /(^|[^\p{L}])(von|start|kommen|kommt|anfang|ein)($|[^\p{L}])|beginn|^ab$/u.test(h);
  const to = /(^|[^\p{L}])(bis|ende|gehen|geht|stopp?|aus)($|[^\p{L}])|(dienst|arbeits|pausen)ende/u.test(h);
  if (/pause|unterbrechung|jause|^mittag/.test(h)) return from && to ? 'break' : from ? 'breakFrom' : to ? 'breakTo' : 'break';
  if (from && to) return 'span';
  if (from) return 'from';
  if (to) return 'to';
  if (/^(datum|date|tag|arbeitstag|tag\/datum|datum\/tag)$/.test(h)) return 'date';
  if (/^(ma|mitarbeiter|dienstnehmer|arbeitnehmer|kolleg|(vor|nach|zu|familien)?name|vor- und|person)(?!al)/.test(h) && !/nr|nummer|^ma./.test(h)) return 'who';
  if (/stunden|std|dauer|summe|gesamt|netto|arbeitszeit|^ist/.test(h) && !/über|mehr|saldo|plus|minus|konto|nacht|sonn|feier/.test(h)) return 'total';
  return null;
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const gross = (start: string, end: string) => ((n) => (n <= 0 ? n + 1440 : n))(minutes(end) - minutes(start));
/** "7,30" is half past seven and "7,75" a quarter to eight. */
const withComma = (hours: string, rest: string) => Number(hours) * 60 + (rest.length === 2 && !/25|50|75/.test(rest) && Number(rest) < 60 ? Number(rest) : Math.round(Number(`0.${rest}`) * 60));

/** "7", "7h", "0700", "ab 7:00", "7,5" or a date with the time behind it, in a column of clock times. */
function clock(text: string, after: string | null = null): string | null {
  const s = text
    .trim()
    .replace(/^(?:ab|ca\.?|von|bis|um|~)\s*/i, '')
    .replace(/^(?:\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})?|\d{4}-\d{2}-\d{2})[,T\s]\s*(?=\d{1,2}:\d{2})/, '')
    .replace(/\s*(uhr|h)\.?$/i, '')
    .replace(/^(\d{1,2})([0-5]\d)$/, '$1:$2')
    .trim();
  const known = after ? parseEndTime(s, after) : parseTime(s);
  if (known) return known;
  const n = /^(\d{1,2})(?:[.,](\d+))?$/.exec(s);
  const total = n ? withComma(n[1], n[2] ?? '0') : NaN;
  return total <= 1440 ? `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}` : null;
}

const PIECE = String.raw`\d{1,2}(?:[:.]\d{2})?`;
/** A length: 0:30, 30, "30 min", 0,5, "½ h", "2x15", "15+15" or from–to. Up to four are hours, more are minutes. */
function pauseLength(text: string): number | null {
  const s = text
    .replace(/½|1\/2|halbe/gi, '0,5 ')
    .replace(/¼|1\/4|viertel/gi, '0,25 ')
    .replace(/¾|3\/4/g, '0,75 ')
    .replace(/^eine\s/i, '1 ')
    .replace(/^(?:pause|mittag|jause)\s*:?\s*|\s*(?:pause|mittag|jause)$/gi, '')
    .trim();
  if (/^(?:keine?|nein|ohne)$/i.test(s)) return 0;
  const parts = s.split(/\s*(?:\+|&|,\s|;|\sund\s)\s*/i);
  if (parts.length > 1) return parts.reduce<number | null>((sum, p) => ((n) => (sum === null || n === null ? null : sum + n))(pauseLength(p)), 0);
  const times = /^(\d)\s*[x×*]\s*(.+)$/i.exec(s);
  if (times) return ((n) => n && Number(times[1]) * n)(pauseLength(times[2]));
  const within = (n: number) => (n <= 240 ? n : null);
  const span = new RegExp(`^(${PIECE})\\s*(?:-|–|bis)\\s*(${PIECE})(?:\\s*uhr)?$`, 'i').exec(s);
  if (span) return ((a, b) => (a && b ? within(gross(a, b)) : null))(clock(span[1]), clock(span[2]));
  const hm = /^(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(?:h|std\.?))?$/i.exec(s);
  if (hm) return within(Number(hm[1]) * 60 + Number(hm[2]));
  if (/^0[.,]\d{3,}$/.test(s)) return within(Math.round(Number(s.replace(',', '.')) * 1440)); // part of a day, as spreadsheets store times
  const n = /^(\d+)(?:[.,](\d+))?\s*(min|m(?!\p{L})|'|h|std|stunde)?(\D*)$/iu.exec(s);
  if (!n) return null;
  const hours = /^(h|std|stunde)/i.test(n[3] ?? '') || (!n[3] && Number(`${n[1]}.${n[2] ?? 0}`) <= 4);
  return within(hours ? withComma(n[1], n[2] ?? '0') : Number(n[1]));
}

/** Hours of the day: 8:30, 8,5, and 8,30 can be either. */
function hours(text: string): number[] {
  const m = /^(\d{1,2}):(\d{2})(?!\d)/.exec(text);
  if (m) return [Number(m[1]) * 60 + Number(m[2])];
  const n = /^(\d{1,2})(?:[.,](\d+))?\s*(?:h|std\.?)?$/i.exec(text);
  return n ? [Math.round(Number(`${n[1]}.${n[2] ?? 0}`) * 60), withComma(n[1], n[2] ?? '0')] : [];
}
/** What a sum of the day tells about the break, when nothing else does. */
function breakFromTotal(whole: number, totals: number[]): number | null {
  const left = totals.map((t) => whole - t).filter((n) => n >= 0 && n <= 180);
  return left.find((n) => n % 5 === 0) ?? left[0] ?? null;
}

type Spans = { spans: Array<[string, string]>; pause: number | null } | { why: string };
const NO_TIMES = 'keine Uhrzeiten';

/** Zeros stand for a day without work. */
function real(spans: Array<[string, string]>, pause: number | null): Spans {
  const work = spans.filter(([a, b]) => a !== '00:00' || b !== '00:00');
  if (!work.length) return { why: NO_TIMES };
  if (work.some(([a, b]) => a === b)) return { why: 'Beginn und Ende sind gleich' };
  return { spans: work, pause };
}

/** Lines without headings: times in pairs, then a break, then perhaps the sum. */
function looseSpans(cells: string[]): Spans {
  let pause: number | null = null;
  let unclear = false;
  const add = (length: string) => {
    const n = pauseLength(length);
    if (n === null) unclear = true;
    else pause = (pause ?? 0) + n;
    return ' ';
  };
  const LENGTH = String.raw`${PIECE}\s*(?:-|–|bis)\s*${PIECE}|\d\s*[x×]\s*\d+|(?:½|1\/2|halbe|eine)\s*(?:h|std|stunde)?|\d+(?:[.,:]\d+)?\s*(?:min(?:uten)?|h|std|stunden?)?`;
  const WITH_UNIT = String.raw`(?:½|1\/2|halbe|eine)\s*(?:h|std|stunde)?|(?<![\d.,:])\d+(?:[.,:]\d+)?\s*(?:min(?:uten)?|h|std|stunden?)`;
  let rest = cells
    .join(' ')
    .replace(new RegExp(`(?:pause|mittag|jause|p\\.)\\s*:?\\s*(${LENGTH})|(${WITH_UNIT})\\.?\\s*(?:pause|mittag|jause)(?!\\p{L})|(\\d+\\s*min)(?:uten)?\\.?(?!\\p{L})`, 'giu'), (_, a, b, c) => add(a ?? b ?? c))
    .replace(/keine pause|ohne pause/gi, () => add('0'));
  const spans: Array<[string, string]> = [];
  const TIME = String.raw`\d{1,2}(?:[:.]\d{2})?|(?!20[2-9]\d)[0-2]\d[0-5]\d`;
  rest = rest.replace(new RegExp(`(?<![\\d.,:])(${TIME})\\s*(?:h|uhr)?\\s*(?:-|–|—|bis)\\s*(${TIME})(?![\\d:]|[.,]\\d)`, 'gi'), (all, a, b) => {
    const start = clock(a);
    const end = start && clock(b, start);
    if (!start || !end) return all;
    spans.push([start, end]);
    return ' ';
  });
  const left = (rest.match(/(?<![\d.,:])\d{1,2}[:.]\d{2}(?![\d:]|[.,]\d)/g) ?? []).map((x) => clock(x)).filter((x): x is string => !!x);
  if (!spans.length) {
    if (left.length < 2) return { why: left.length ? 'Beginn oder Ende fehlt' : NO_TIMES };
    while (left.length >= 2) {
      const last = spans[spans.length - 1];
      const [a, b] = left;
      if (last && minutes(a) > minutes(last[0]) && minutes(b) > minutes(a) && minutes(b) < minutes(last[1])) {
        pause = (pause ?? 0) + gross(a, b);
      } else if (!last || (minutes(a) >= minutes(last[1]) && minutes(b) > minutes(a))) spans.push([a, b]);
      else break;
      left.splice(0, 2);
    }
  }
  // "7-16 (12:00-12:30)": what lies within the other is the break
  for (let i = spans.length - 1; i >= 0; i--) {
    const [a, b] = spans[i];
    if (!spans.some(([x, y]) => gross(x, a) < 1440 && gross(x, a) + gross(a, b) < gross(x, y))) continue;
    pause = (pause ?? 0) + gross(a, b);
    spans.splice(i, 1);
  }
  if (unclear) return { why: 'Pause nicht erkannt' };
  if (pause === null) {
    const whole = spans.reduce((n, [a, b]) => n + gross(a, b), 0);
    // a number behind a word belongs to it: "Hauptstraße 45"
    const tokens = rest.split(/\s+/).filter(Boolean);
    const numbers = tokens.filter((x, i) => /^\d{1,3}(?:,\d+)?$/.test(x) && (!/\p{L}/u.test(tokens[i - 1] ?? '') || cells.some((c) => c.trim() === x)));
    const first = left.length ? [minutes(left[0])] : numbers.length ? [numbers[0]].flatMap((x) => ((n) => (n <= 4 || (n * 60 <= whole && n <= 16) ? hours(x) : [n]))(Number(x.replace(',', '.')))) : [];
    pause = first.length ? (first[0] <= 120 && first[0] < whole ? first[0] : breakFromTotal(whole, first)) : null;
  }
  return real(spans, pause);
}

function columnSpans(row: string[], cols: Array<Column | null>): Spans {
  const spans: Array<[string, string]> = [];
  let start: string | null = null;
  let pauseStart: string | null = null;
  let pause: number | null = null;
  let total: number[] = [];
  let half = false;
  let bad: string | null = null;
  cols.forEach((c, i) => {
    const text = (row[i] ?? '').trim();
    // "U" or "Urlaub" where a time could stand
    if (!c || NOTHING.test(text) || !/\d|½|halbe|kein/i.test(text)) return;
    if (c === 'span' || (c === 'total' && new RegExp(`${PIECE}\\s*(?:-|–|bis)\\s*\\d`, 'i').test(text))) {
      const got = looseSpans([text]);
      if ('why' in got) {
        if (got.why !== NO_TIMES) bad = got.why;
      } else {
        spans.push(...got.spans);
        if (got.pause !== null) pause = (pause ?? 0) + got.pause;
      }
    } else if (c === 'from') {
      half ||= !!start;
      start = clock(text);
      if (!start) bad = 'Uhrzeit nicht erkannt';
    } else if (c === 'to') {
      const end = clock(text, start);
      if (!end) bad = 'Uhrzeit nicht erkannt';
      else if (start) spans.push([start, end]);
      else half = true;
      start = null;
    } else if (c === 'break') {
      const n = pauseLength(text);
      if (n === null) bad = 'Pause nicht erkannt';
      else pause = (pause ?? 0) + n;
    } else if (c === 'breakFrom') pauseStart = clock(text);
    else if (c === 'breakTo') {
      const end = clock(text);
      if (pauseStart && end) pause = (pause ?? 0) + (pauseStart === end ? 0 : gross(pauseStart, end));
      pauseStart = null;
    } else if (c === 'total' && !total.length) total = hours(text);
  });
  if (bad) return { why: bad };
  if (half || start) return { why: 'Beginn oder Ende fehlt' };
  if (!spans.length) return { why: total.some((n) => n > 0) ? 'nur Stunden, keine Uhrzeiten' : NO_TIMES };
  return real(spans, pause ?? breakFromTotal(spans.reduce((n, [a, b]) => n + gross(a, b), 0), total));
}

const CAPITAL = /^\p{Lu}[\p{L}.'’-]*$/u;
/** "Anna", "Anna Huber" or "Huber Anna": at least one word is a first name we know. */
const isName = (s: string): boolean => ((words) => words.length <= 4 && words.every((w) => CAPITAL.test(w)) && !words.every((w) => MONTH_WORD.test(w)) && words.some(isFirstName))(s.trim().split(/\s+/));
/** Whose list it is, from a title such as "Tischlerei Holzer, Lena Berger". */
function nameIn(cell: string): string {
  const turned = /^(\p{Lu}[\p{L}'’-]+), ?(\p{Lu}[\p{L}'’-]+)$/u.exec(cell.trim());
  if (turned && isFirstName(turned[2]) && !isFirstName(turned[1])) return `${turned[2]} ${turned[1]}`;
  return cell.split(/[,;:–|]\s*|\s-\s/).find(isName)?.trim() ?? '';
}

/** One table for several people side by side: whose column it is, by its heading or the row above. */
function peopleOfColumns(headings: string[], cols: Array<Column | null>, above: string[]): string[] | null {
  const mine = (c: Column | null | undefined) => !!c && c !== 'date' && c !== 'who';
  const own = headings.map((h, i) => (mine(cols[i]) ? h.replace(/(?<!\p{L})(?:von|bis|start|ende|beginn|kommen|gehen|pause|stunden|std)(?!\p{L})|[():.-]/giu, ' ').trim().replace(/\s+/g, ' ') : ''));
  let last = '';
  const over = headings.map((_, i) => ((last = above[i]?.trim() || last), mine(cols[i]) ? last : ''));
  return [own, over].find((names) => new Set(names.filter(isName)).size > 1)?.map((n) => (isName(n) ? n : '')) ?? null;
}

/** A date with month and day the other way round, "11/28/2026", tells how all others in the list are meant. */
function usualDates(text: string): string {
  const slashed = Array.from(text.matchAll(/(?<!\d)(\d{1,2})\/(\d{1,2})\/\d{4}(?!\d)/g));
  if (!slashed.some((m) => Number(m[2]) > 12) || slashed.some((m) => Number(m[1]) > 12)) return text;
  return text.replace(/(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/g, '$2/$1/$3');
}
/** Times with AM and PM, and messages copied out of WhatsApp: who has sent it, and on which day. */
const plain = (text: string): string =>
  (/\d\s*p\.?m\b/i.test(text) ? text.replace(/(?<!\d)(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b\.?/gi, (_, h, m, half) => `${(Number(h) % 12) + (/p/i.test(half) ? 12 : 0)}:${m ?? '00'}`) : text).replace(
    /^\u200e?\[?(\d{1,2}\.\d{1,2}\.\d{2,4}),? \d{1,2}:\d{2}(?::\d{2})?\]?(?: [-–])? ([^:\n\t]{1,40}): ?(.*)$/gm,
    (_, date, who, message) => `${who}\t${/^\D{0,15}\d{1,2}\.\s?(?:\d{1,2}\.|\p{L}{3})/u.test(message) ? message : `${date} ${message}`}`,
  );

/** `month` ("2026-11") helps where the lines only have the number of the day; `today` gives dates without a year theirs. */
export function readTimesheet(text: string, today: ISODate, month: string | null = null): ReadSheet {
  const out: ReadSheet = { shifts: [], absent: [], unread: [], needsMonth: false, mixed: false };
  const lines = text.split(/\r?\n/, MAX_LINES);
  for (const l of lines) if (l.length > MAX_LINE) out.unread.push({ text: `${l.slice(0, 80)} …`, why: 'Zeile zu lang' });
  const rows = parseCsv(plain(usualDates(lines.filter((l) => l.length <= MAX_LINE).join('\n'))));

  let cols: Array<Column | null> | null = null;
  let headings: string[] = [];
  let columnPeople: string[] | null = null;
  /** Dates as headings, one line per person. */
  let across: Array<ISODate | null> | null = null;
  let context: { year: number | null; month: number | null } = month ? { year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)) } : { year: null, month: null };
  let last: ISODate | null = null;
  let above: string[] = [];

  // parts of the list one below another, each perhaps with its own person
  interface Part {
    name: string;
    /** What stands above it, and may be a name. */
    title: string;
    shifts: ListedShift[];
    absent: ReadSheet['absent'];
  }
  const parts: Part[] = [{ name: '', title: '', shifts: [], absent: [] }];
  let part = parts[0];
  let title = '';
  let lastWho = '';
  const begin = (name: string) => {
    if (part.shifts.length || part.absent.length) parts.push((part = { name, title: '', shifts: [], absent: [] }));
    else part.name = name;
    lastWho = '';
    last = null;
  };

  const calendar = (y: number, m: number, d: number) => parseDate(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  /** Without a year: the last one in which it is not far ahead. */
  const nearest = (m: number, d: number) => {
    const year = context.year ?? Number(today.slice(0, 4));
    const date = m >= 1 && m <= 12 ? calendar(year, m, d) : null;
    return date && context.year === null && date > addDays(today, 31) ? calendar(year - 1, m, d) : date;
  };
  /** The day at the beginning of a text, and what follows it. */
  const dayIn = (cell: string, only: boolean): { date: ISODate | null; rest: string; bare?: boolean } | null => {
    const s = cell.trim().replace(WEEKDAY, '');
    const full = /^(\d{4}-\d{2}-\d{2}|\d{1,2}\.\s?\d{1,2}\.\s?(?:\d{4}|\d{2})(?![\d:.])|\d{1,2}[/-]\d{1,2}[/-]\d{4})/.exec(s);
    if (full) return { date: parseDate(full[1].replace(/\s/g, '').replace(/^(\d{1,2})-(\d{1,2})-/, '$1.$2.')), rest: s.slice(full[1].length) };
    const short = /^(\d{1,2})\.\s?(\d{1,2})\.(?!\d)/.exec(s) ?? (only ? /^(\d{1,2})\.(\d{1,2})$/.exec(s) : null);
    if (short) return { date: nearest(Number(short[2]), Number(short[1])), rest: s.slice(short[0].length) };
    const named = /^(\d{1,2})[.\s-]\s*(\p{L}{3,})(?!\p{L})\.?(?:[\s-]*(20\d{2}|2\d(?=$|,|\s+\d)))?/u.exec(s);
    if (named && MONTH_WORD.test(named[2])) {
      const [d, m] = [Number(named[1]), monthNo(named[2])];
      return { date: named[3] ? calendar(Number(named[3].padStart(4, '20')), m, d) : nearest(m, d), rest: s.slice(named[0].length) };
    }
    const bare = only ? /^(\d{1,2})\.?(?:\s+(?:mo|di|mi|do|fr|sa|so)\.?)?$/i.exec(s) : null;
    if (!bare || Number(bare[1]) < 1 || Number(bare[1]) > 31) return null;
    return { date: context.month && context.year ? calendar(context.year, context.month, Number(bare[1])) : null, rest: '', bare: true };
  };
  const take = (person: string, date: ISODate, line: string, got: Spans, inTable: boolean) => {
    if ('why' in got) {
      // in a table an empty day is a free one
      if (got.why !== NO_TIMES || (!inTable && hasLength(line))) out.unread.push({ text: line, why: got.why });
      return;
    }
    const whole = got.spans.reduce((n, [a, b]) => n + gross(a, b), 0);
    if (got.pause !== null && got.pause >= whole) return void out.unread.push({ text: line, why: 'Pause so lang wie die Arbeitszeit' });
    // a break belongs to the longest part of the day
    const longest = got.spans.reduce((best, s, i) => (gross(...s) > gross(...got.spans[best]) ? i : best), 0);
    got.spans.forEach(([start, end], i) => part.shifts.push({ person, date, start, end, breakMinutes: i === longest ? got.pause && Math.min(got.pause, gross(start, end) - 1) : got.pause === null ? null : 0 }));
  };

  for (const row of rows) {
    const line = row.filter(Boolean).join(' ').replace(/\s+/g, ' ');
    const found = row.map(columnOf);
    const table = (found.includes('from') && found.includes('to')) || (found.includes('span') && (found.includes('date') || found.includes('who')));
    if (table && !/\d{1,2}[:.]\d{2}/.test(line)) {
      // "Pause von | bis"
      found.forEach((c, i) => c === 'to' && found[i - 1] === 'breakFrom' && /^(bis|ende)$/i.test(row[i].trim()) && (found[i] = 'breakTo'));
      // the sum of the breaks beside them
      if (found.filter((c) => c === 'break').length > 1) found.forEach((c, i) => c === 'break' && /summe|gesamt/i.test(row[i]) && (found[i] = null));
      if (cols && part.shifts.length) begin('');
      part.title ||= title;
      title = '';
      [cols, headings, across] = [found, row, null];
      columnPeople = peopleOfColumns(row, found, above);
      continue;
    }
    const dates = row.map((c) => dayIn(c, false));
    if (dates.filter((d) => d?.date && !d.rest.trim()).length > 2) {
      [across, cols] = [dates.map((d) => d?.date ?? null), null];
      continue;
    }

    const first = row.findIndex((c) => c.replace(WEEKDAY, ''));
    const named = cols ? Math.max(cols.findIndex((c, i) => c === 'date' && /dat/i.test(headings[i])), cols.indexOf('date')) : -1;
    if (across && !dates[first]?.date) {
      const who = row.find((c) => /^\p{L}/u.test(c)) ?? '';
      across.forEach((date, i) => date && hasLength(row[i] ?? '') && take(who, date, `${who} ${row[i]}`.trim(), looseSpans([row[i]]), false));
      continue;
    }
    // "Anna: Mo 2.11. 7:00-16:00"
    const spoken = first >= 0 && !WHO.test(row[first]) ? /^(\p{L}[\p{L} .'’-]{1,40}):\s+(.*\d.*)$/u.exec(row[first]) : null;
    if (spoken && dayIn(spoken[2], false)) row.splice(first, 1, /^(datum|zeitraum|monat|von|stand|woche|abrechnung|periode|tag)/i.test(spoken[1]) ? '' : spoken[1], spoken[2]);

    // the bare number of a day stands at the beginning of its line, any other date may stand further on
    const days = row.map((c) => dayIn(c, row.length > 1));
    const full = days.findIndex((d) => d && !d.bare);
    const at = named >= 0 ? named : full >= 0 ? full : days.findIndex((d, i) => !!d && i === first);
    let day = at >= 0 && !TOTAL.test(row[0]) ? days[at] : null;
    const others = row.map((c, i) => (i === at ? (day?.rest ?? c) : c)).filter(Boolean);
    const times = others.join(' ').replace(/\d{1,2}\.\s?\d{1,2}\.(?:\s?\d{2,4})?/g, ' ').match(/\d{1,2}[:.]\d{2}(?!\d)/g)?.length ?? 0;
    if (day && WEEK.test(row[0]) && at !== named && times < 2) day = null;

    if (!day) {
      const summary = TOTAL.test(line) || WEEK.test(line);
      // a title: whose list it is, and of which month
      if (times < 2) {
        const who = row.findIndex((c) => WHO.test(c));
        const said = who >= 0 ? row[who].replace(WHO, '') || row.slice(who + 1).find((c) => c && /\p{L}{2}/u.test(c)) || '' : '';
        const own = (said && (nameIn(said) || (/^\p{L}+, ?\p{L}+$/u.test(said) ? said : said.split(/[,;]/)[0].trim()))) || (first >= 0 && !summary && !/\d{1,2}[:.]\d{2}/.test(line) ? nameIn(row[first]) : '');
        if (own) begin(own);
        else if (!summary && !AWAY_WORD.test(line)) {
          const words = line.replace(MONTH, ' ').replace(/20\d{2}|stunden(?:liste|aufzeichnung|zettel)|(?:arbeits)?zeit(?:aufzeichnung|nachweis|erfassung)|monat/gi, ' ').replace(/\s+/g, ' ').trim();
          if (/^\p{L}[\p{L} .,'’&-]{2,60}$/u.test(words)) title = words;
        }
        above = row;
        const together = MONTH_YEAR.exec(line);
        const m = together ?? (who >= 0 ? null : MONTH.exec(line));
        const y = together ? [together[0], together[2]] : /(?<!\d)(20\d{2})(?!\d)/.exec(line);
        const numeric = /(?<![\d.])(0?[1-9]|1[0-2])[./](20\d{2})(?!\d)/.exec(line);
        const span = /(?:zeitraum|von|vom|monat|abrechnung).*?\d{1,2}\.(\d{1,2})\.(20\d{2})/i.exec(line);
        if (!month) {
          if (m) context = { month: monthNo(m[1]), year: y ? Number(y[1]) : context.year ?? yearOf(monthNo(m[1]), today) };
          else if (span && !context.month) context = { month: Number(span[1]), year: Number(span[2]) };
          else if (numeric) context = { month: Number(numeric[1]), year: Number(numeric[2]) };
          else if (y && !context.year) context = { ...context, year: Number(y[1]) };
        }
      }
      if (summary) continue;
      const undated = named >= 0 ? !!row[named]?.trim() : !last;
      if (undated && (times > 1 || (named >= 0 && times))) out.unread.push({ text: line, why: 'Datum nicht erkannt' });
      // a second line for the same day has no date of its own
      if (undated || times < 2) continue;
    }
    const date: ISODate | null = day ? day.date : last;
    if (!date) {
      if (day?.bare && !context.month) out.needsMonth ||= times > 0 || !!cols;
      else if (times) out.unread.push({ text: line, why: 'Datum nicht erkannt' });
      continue;
    }
    // "1.11.2026 - 30.11.2026" above the table
    if (/^\s*(?:-|–|bis)\s*\d{1,2}\.\d{1,2}\./.test(day?.rest ?? '')) {
      if (!month) context = { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
      continue;
    }
    last = date;

    const whoAt = cols ? cols.flatMap((c, i) => (c === 'who' ? [i] : [])).sort((a, b) => Number(/^vor/i.test(headings[b])) - Number(/^vor/i.test(headings[a]))) : [];
    const before = !cols && at > 0 ? row.slice(0, at).filter((c) => /^\p{L}[\p{L} .,'’-]+$/u.test(c) && c.replace(WEEKDAY, '')).join(' ') : '';
    const behind = !cols && !before && row.length > 1 ? row.slice(at + 1).find((c) => isName(c)) ?? '' : '';
    // the name often only stands in the first of its lines
    lastWho = whoAt.map((i) => row[i]?.trim()).filter(Boolean).join(' ') || before || behind || lastWho;

    const cells = row.filter((_, i) => i !== at && !whoAt.includes(i));
    if (cells.some((c) => AWAY.test(c.trim())) || (!cols && AWAY_WORD.test(others.join(' ')))) {
      part.absent.push({ person: lastWho, date });
      if (times > 1) out.unread.push({ text: line, why: 'zählt nicht als Arbeit' });
      continue;
    }
    if (!cols) take(lastWho, date, line, looseSpans(row.flatMap((c, i) => (i === at ? [day?.rest ?? c] : i < at || c === behind ? [] : [c]))), false);
    else if (columnPeople) for (const who of new Set(columnPeople.filter(Boolean))) take(who, date, line, columnSpans(row, cols.map((c, i) => (columnPeople![i] === who ? c : null))), true);
    else take(lastWho, date, line, columnSpans(row, cols), true);
  }

  // titles only tell people apart when they differ; the same days once more without any title are somebody else's
  const filled = parts.filter((p) => p.shifts.length || p.absent.length);
  const titles = new Set(filled.map((p) => p.name || p.title));
  const nameless = filled.filter((p) => !p.name && !p.title);
  const twice = nameless.length > 1 && new Set(nameless.flatMap((p) => [...new Set(p.shifts.map((s) => s.date))])).size < nameless.reduce((n, p) => n + new Set(p.shifts.map((s) => s.date)).size, 0);
  for (const p of filled) {
    const own = p.name || (titles.size > 1 ? p.title : '') || (twice ? `Liste ${nameless.indexOf(p) + 1}` : '');
    for (const s of p.shifts) out.shifts.push({ ...s, person: s.person || own });
    for (const a of p.absent) out.absent.push({ ...a, person: a.person || own });
  }
  out.mixed = overlapping(out.shifts.filter((s) => !s.person));
  return out;
}

/** Several long shifts at the same time, on more than one day or on most of them. */
function overlapping(shifts: ListedShift[]): boolean {
  const byDay = new Map<ISODate, ListedShift[]>();
  for (const s of shifts) if (gross(s.start, s.end) >= 120) byDay.set(s.date, [...(byDay.get(s.date) ?? []), s]);
  const days = [...byDay.values()].filter((day) => day.some((a, i) => day.slice(i + 1).some((b) => minutes(a.start) < minutes(b.start) + gross(b.start, b.end) && minutes(b.start) < minutes(a.start) + gross(a.start, a.end))));
  return days.length > 1 || (days.length > 0 && days.length * 2 >= byDay.size);
}

const hasLength = (s: string) => (s.match(/\d+/g) ?? []).some((n) => Number(n) > 0);
/** "November" without a year: the last one that has begun. */
const yearOf = (month: number, today: ISODate) => Number(today.slice(0, 4)) - (isoDateFromYMD(Number(today.slice(0, 4)), month, 1) > today ? 1 : 0);
