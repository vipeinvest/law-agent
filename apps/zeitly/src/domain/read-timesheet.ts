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
  /** The same days come more than once without a name beside them: nobody can say whether that is one person. */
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
const AWAY = /^(?:urlaub(?:s?tage?)?|krank(?:enstand|meldung)?|zeitausgleich|za|pflege(?:urlaub|freistellung)|sonderurlaub|betriebsurlaub)(?!\p{L})|^[uk]$/iu;
const AWAY_WORD = /(?<!\p{L})(?:urlaub|krank(?:enstand)?|zeitausgleich|pflegeurlaub|pflegefreistellung|sonderurlaub|betriebsurlaub)(?!\p{L})/iu;
const NOTHING = /^[-–—\s]*$/;
/** Who signs, checks or pays is not the person whose times these are. */
const OTHERS = /(?:dienst|arbeit|auftrag)geber|vorgesetzt|unterschrift|unterzeichn|(?:ge|über)prüf|genehmigt|freigegeben|freigabe|kontroll|erstellt|gedruckt|verantwortlich|bearbeite|bauleit|(?<!\p{L})(?:leitung|chef|kunde|inhaber|firma)/iu;
/** Companies, places and parts of a table. */
const NOBODY = /(?<!\p{L})(?:\p{L}+erei|gmbh|kg|og|e\. ?u\.?|café|cafe|gast(?:haus|hof|stätte)|wirtshaus|autohaus|kaufhaus|hotel|restaurant|pizzeria|imbiss|praxis|ordination|apotheke|friseur|salon|verein|werk|büro|home.?office|telearbeit|außendienst|innendienst|lager|küche|werkstatt|montage|baustelle|filiale|standort|projekt|objekt|abteilung|service|kasse|theke|verkauf|zentrale|(?:erste|zweite|dritte|vierte|fünfte|letzte)r?|\p{L}*woche|vormittags?|mittags?|nachmittags?|abends?|morgens?|nachts?|früh|spät|\p{L}*dienst|\p{L}*schicht|tour|teil|seite|blatt|liste|\p{L}*tag|\p{L}*tage|\p{L}*stunden|summe|gesamt|soll|ist|plan|arbeitszeit|zeiten|bemerkung|notiz)(?!\p{L})/iu;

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
  if (/stunden|std|dauer|summe|gesamt|netto|arbeitszeit|^(uhr|dienst)?zeit(en)?$|^ist/.test(h) && !/über|mehr|saldo|plus|minus|konto|nacht|sonn|feier/.test(h)) return 'total';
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
    .join('\t')
    .replace(new RegExp(`(?:pause|mittag|jause|p\\.)\\s*:?\\s*(${LENGTH})|(${WITH_UNIT})\\.?\\s*(?:pause|mittag|jause)(?!\\p{L})|(\\d+\\s*min)(?:uten)?\\.?(?!\\p{L})`, 'giu'), (_, a, b, c) => add(a ?? b ?? c))
    .replace(/keine pause|ohne pause/gi, () => add('0'));
  const spans: Array<[string, string]> = [];
  const TIME = String.raw`\d{1,2}(?:[:.]\d{2})?|(?!20[2-9]\d)[0-2]\d[0-5]\d`;
  rest = rest.replace(new RegExp(`(?<![\\d.,:])(${TIME})\\s*(?:h|uhr)?\\s*(?:-|–|—|bis)\\s*(${TIME})(?![\\d:]|[.,]\\d)`, 'gi'), (all, a, b, at, whole) => {
    // "Hauptstraße 12-14", "Top 8-9"
    if (!/[:.]|\d{4}|uhr/i.test(all) && !/^ ?(?:uhr|h)(?!\p{L})/iu.test(whole.slice(at + all.length)) && /(?<!(?<!\p{L})(?:von|ab|zeit|arbeitszeit|arbeit|uhr|und|dann))[\p{L}.)] *$/iu.test(whole.slice(0, at))) return all;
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
    // a number beside a word may belong to it: "Hauptstraße 45", "30 km", "2 Türen"
    const tokens = rest.split(/\s+/).filter(Boolean);
    const alone = (i: number) => !/[\p{L}–-]/u.test(tokens[i - 1] ?? '') && !(/^(?:k?m|m²|m2|qm|lfm|kg|t|l|stk|stück|%|€|euro)(?!\p{L})/iu.test(tokens[i + 1] ?? '') || (/^\p{L}/u.test(tokens[i + 1] ?? '') && Number(tokens[i].replace(',', '.')) % 5 !== 0));
    const numbers = tokens.filter((x, i) => /^\d{1,3}(?:,\d+)?$/.test(x) && (cells.some((c) => c.trim() === x) || alone(i)));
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
/** Somebody who may be named: no company, no place, no boss. */
const isWho = (s: string) => /^\p{Lu}/u.test(s) && s.split(/\s+/).every((w) => CAPITAL.test(w)) && s.split(/\s+/).length <= 4 && !NOBODY.test(s) && !OTHERS.test(s) && !s.split(/\s+/).some((w) => MONTH_WORD.test(w) && !isFirstName(w));
/** Whose list it is, from a title such as "Tischlerei Holzer, Lena Berger". */
function nameIn(cell: string): string {
  const turned = /^(\p{Lu}[\p{L}'’-]+), ?(\p{Lu}[\p{L}'’-]+)$/u.exec(cell.trim());
  if (turned && isFirstName(turned[2]) && !isFirstName(turned[1])) return `${turned[2]} ${turned[1]}`;
  return cell.split(/[,;:–|]\s*|\s-\s/).find((x) => isName(x) && isWho(x.trim()))?.trim() ?? '';
}

/** "Name: Lena Berger   Personalnr: 17", "Name: | Berger | Vorname: | Lena". */
function labelled(row: string[]): { name: string; given: string } {
  const value = (label: RegExp) => {
    const at = row.findIndex((c) => label.test(c.trim()));
    if (at < 0) return '';
    const own = row[at].trim().replace(label, '');
    const text = (own || row.slice(at + 1).find((c) => c.trim()) || '').split(/\s{2,}|\s+\p{L}[\p{L}.-]*\s*:/u)[0].trim();
    const name = nameIn(text) || (/^\p{L}+, ?\p{L}+$/u.test(text) ? text : text.split(/[,;]/)[0].trim());
    return /^\p{L}[^\d:]*\p{L}\.?$/u.test(name) && !columnOf(name) && !WEEKDAY.test(name) ? name : '';
  };
  return { name: value(WHO), given: value(/^vorname\s*:?\s*(?!\p{L}*name)/iu) };
}

/** One table for several people side by side: whose column it is, by its heading or the row above. */
function peopleOfColumns(headings: string[], cols: Array<Column | null>, above: string[]): string[] | null {
  const times = (i: number) => cols[i] === 'from' || cols[i] === 'to' || cols[i] === 'span';
  if (cols.filter((c) => c === 'from' || c === 'span').length < 2) return null;
  const own = headings.map((h) => h.replace(/(?<!\p{L})(?:von|bis|start|ende|beginn|kommen|gehen|pause|stunden|std|uhrzeit|zeit)(?!\p{L})|[():.-]/giu, ' ').trim().replace(/\s+/g, ' '));
  let last = '';
  const over = headings.map((_, i) => (last = above[i]?.trim() || last));
  for (const names of [own, over]) {
    const all = [...new Set(names.filter((n, i) => times(i) && n))];
    if (all.length < 2 || all.some((n) => NOBODY.test(n) || WEEKDAY.test(n)) || !(all.some(isName) || all.every(isWho))) continue;
    // breaks and sums belong to the person in front of them
    let who = '';
    return names.map((n, i) => (cols[i] && cols[i] !== 'date' && cols[i] !== 'who' ? (who = all.includes(n) ? n : times(i) ? '' : who) : ''));
  }
  return null;
}

/** A date with month and day the other way round, "11/28/2026", tells how all others in the list are meant. */
function usualDates(text: string): string {
  const slashed = Array.from(text.matchAll(/(?<!\d)(\d{1,2})\/(\d{1,2})\/\d{4}(?!\d)/g));
  if (!slashed.some((m) => Number(m[2]) > 12) || slashed.some((m) => Number(m[1]) > 12)) return text;
  return text.replace(/(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/g, '$2/$1/$3');
}
const SENDER = '\u0001';
/** Times with AM and PM, and messages copied out of WhatsApp: who has sent it, and on which day. */
const plain = (text: string): string =>
  (/\d\s*p\.?m\b/i.test(text) ? text.replace(/(?<!\d)(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b\.?/gi, (_, h, m, half) => `${(Number(h) % 12) + (/p/i.test(half) ? 12 : 0)}:${m ?? '00'}`) : text).replace(
    /^\u200e?(?:\[(\d{1,2}\.\d{1,2}\.\d{2,4}),? \d{1,2}:\d{2}(?::\d{2})?\]|(\d{1,2}\.\d{1,2}\.\d{2,4}),? \d{1,2}:\d{2}(?::\d{2})? [-–]) ([^:\n\t]{0,40}[^:\n\t\d ][^:\n\t]{0,40}|\+[\d ]{8,20}): (.*)$/gm,
    (_, inBrackets, before, who, message) => {
      const sent = inBrackets ?? before;
      const day = parseDate(sent);
      const back = /(?<!\p{L})vorgestern(?!\p{L})/iu.test(message) ? 2 : /(?<!\p{L})gestern(?!\p{L})/iu.test(message) ? 1 : 0;
      return `${SENDER}${who.replace(/^~\s*/, '')}\t${/^\D{0,15}\d{1,2}\.\s?(?:\d{1,2}\.|\p{L}{3})/u.test(message) ? message : `${day ? addDays(day, -back) : sent} ${message}`}`;
    },
  );
/** Spreadsheets drop the last zero of a typed "7,30"; other times of the list tell that minutes are meant. */
function minutesBehindComma(rows: string[][]): string[][] {
  const cells = rows.flat();
  if (!cells.some((c) => /^\d{1,2},(?:15|45)$/.test(c)) || cells.some((c) => /^\d{1,2},(?:25|5|75)$/.test(c))) return rows;
  return rows.map((r) => r.map((c) => c.replace(/^(\d{1,2}),([1-4])$/, '$1,$20')));
}

/** `month` ("2026-11") helps where the lines only have the number of the day; `today` gives dates without a year theirs. */
export function readTimesheet(text: string, today: ISODate, month: string | null = null): ReadSheet {
  const out: ReadSheet = { shifts: [], absent: [], unread: [], needsMonth: false, mixed: false };
  const lines = text.split(/\r?\n/, MAX_LINES);
  for (const l of lines) if (l.length > MAX_LINE) out.unread.push({ text: `${l.slice(0, 80)} …`, why: 'Zeile zu lang' });
  const rows = minutesBehindComma(parseCsv(plain(usualDates(lines.filter((l) => l.length <= MAX_LINE).join('\n')))));

  let cols: Array<Column | null> | null = null;
  let headings: string[] = [];
  let columnPeople: string[] | null = null;
  /** Dates as headings, one line per person. */
  let across: Array<ISODate | null> | null = null;
  let acrossWho = '';
  let context: { year: number | null; month: number | null } = month ? { year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)) } : { year: null, month: null };
  let last: ISODate | null = null;
  let above: string[] = [];

  // parts of the list one below another, each perhaps with its own person
  interface Part {
    name: string;
    /** What stands above it, and may be a name. */
    title: string;
    /** Its person stood right above the first day, as in lists without headings. */
    bare: boolean;
    shifts: Array<ListedShift & { beside: string }>;
    absent: Array<ReadSheet['absent'][number] & { beside: string }>;
  }
  const parts: Part[] = [{ name: '', title: '', bare: false, shifts: [], absent: [] }];
  let part = parts[0];
  const empty = () => !part.shifts.length && !part.absent.length;
  /** The person in a column of names, and what stands in front of the date where there are no headings. */
  let lastWho = '';
  let beside = '';
  /** What was read above the next days. */
  let next = { name: '', given: '', guess: '', title: '', line: '' };
  // where a list says "Name:", every other name in it is somebody else's: the boss, a customer, a signature
  const hasLabel = rows.some((r) => labelled(r).name);
  const begin = (name: string, title: string, bare: boolean) => {
    if (empty()) [part.name, part.title, part.bare] = [name || part.name, title || part.title, bare];
    else parts.push((part = { name, title, bare, shifts: [], absent: [] }));
    lastWho = beside = '';
  };
  /** Days follow: whose are they? A name that only may be one counts when the list bears it out. */
  const settle = (header: boolean, date: ISODate | null) => {
    const { name, given, guess, title, line } = next;
    next = { name: '', given: '', guess: '', title: '', line: '' };
    const said = given && !name.includes(' ') ? `${given} ${name}`.trim() : name;
    if (said) return begin(said, '', false);
    if (guess && !hasLabel) {
      if (header || empty() || part.bare || (date && last && date <= last)) return begin(guess, '', !header);
      out.unread.push({ text: line, why: 'nicht als Name erkannt' });
    }
    if (header || title) begin('', title, false);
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
    got.spans.forEach(([start, end], i) => part.shifts.push({ person, beside, date, start, end, breakMinutes: i === longest ? got.pause && Math.min(got.pause, gross(start, end) - 1) : got.pause === null ? null : 0 }));
  };

  for (const row of rows) {
    const line = row.filter(Boolean).join(' ').replace(SENDER, '').replace(/\s+/g, ' ');
    const found = row.map(columnOf);
    const table = (found.includes('from') && found.includes('to')) || ((found.includes('span') || row.some((c) => /^(uhr|arbeits|dienst)?zeit(en)?$/i.test(c.trim()))) && (found.includes('date') || found.includes('who')));
    if (table && !/\d{1,2}[:.]\d{2}/.test(line)) {
      // "Pause von | bis"
      found.forEach((c, i) => c === 'to' && found[i - 1] === 'breakFrom' && /^(bis|ende)$/i.test(row[i].trim()) && (found[i] = 'breakTo'));
      // the sum of the breaks beside them
      if (found.filter((c) => c === 'break').length > 1) found.forEach((c, i) => c === 'break' && /summe|gesamt/i.test(row[i]) && (found[i] = null));
      settle(true, null);
      last = null;
      [cols, headings, across] = [found, row, null];
      columnPeople = peopleOfColumns(row, found, above);
      continue;
    }
    const first = row.findIndex((c) => c.replace(WEEKDAY, ''));
    const sender = row[0]?.startsWith(SENDER) ? row[0].slice(1).trim() : '';
    if (sender) row[0] = '';

    // the days as headings: dates, or "2 | 3 | 4" below the name of the month
    const dates = row.map((c) => dayIn(c, false));
    const pure = dates.filter((d) => d?.date && !d.rest.trim()).length;
    const heads = !row[0]?.trim() || !!columnOf(row[0]);
    if (pure > 2 || (pure === 2 && heads && !row.some((c, i) => c.trim() && !dates[i] && !columnOf(c)))) {
      settle(true, null);
      [across, cols, acrossWho] = [dates.map((d) => d?.date ?? null), null, ''];
      continue;
    }
    const numbers = row.map((c) => dayIn(c, true));
    const bare = numbers.flatMap((d, i) => (d?.bare ? [Number(/\d+/.exec(row[i])![0])] : []));
    if (bare.length > 2 && !numbers[0]?.bare && bare.every((n, i) => !i || n > bare[i - 1]) && bare.filter((n, i) => i && n === bare[i - 1] + 1).length > 1 && row.every((c, i) => numbers[i]?.bare || !/\d/.test(c))) {
      settle(true, null);
      if (!context.month) out.needsMonth = true;
      [across, cols, acrossWho] = [numbers.map((d) => d?.date ?? null), null, ''];
      continue;
    }

    const named = cols ? Math.max(cols.findIndex((c, i) => c === 'date' && /dat/i.test(headings[i])), cols.indexOf('date')) : -1;
    if (across && !dates[first]?.date && row.some((c, i) => across![i] !== undefined && hasLength(c))) {
      // also "Anna | Huber", and a second line of the same person without the name
      const until = across.findIndex((d) => d);
      acrossWho = row.slice(0, until < 0 ? 1 : Math.max(until, 1)).filter((c) => /^\p{L}/u.test(c)).join(' ') || acrossWho;
      across.forEach((date, i) => date && hasLength(row[i] ?? '') && take(acrossWho, date, `${acrossWho} ${row[i]}`.trim(), looseSpans([row[i]]), false));
      continue;
    }
    if (across && !dates[first]?.date && row.some((c) => AWAY.test(c.trim()))) continue;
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
        const label = labelled(row);
        const who = row.findIndex((c) => WHO.test(c));
        if (label.name) next = { ...next, name: label.name, given: label.given || next.given };
        else if (label.given) next.given = label.given;
        else if (first >= 0 && !summary && !OTHERS.test(line) && !AWAY_WORD.test(line) && !/\d{1,2}[:.]\d{2}/.test(line)) {
          const words = line.replace(MONTH, ' ').replace(/20\d{2}|stunden(?:liste|aufzeichnung|zettel)|(?:arbeits)?zeit(?:aufzeichnung|nachweis|erfassung)|monat/gi, ' ').replace(/\s+/g, ' ').trim();
          const guess = nameIn(row[first]) || (isName(words) && isWho(words) ? words : '');
          if (guess) next = { ...next, guess, title: '', line };
          else if (/^\p{L}[\p{L} .,'’&-]{2,60}$/u.test(words)) next = { ...next, title: words };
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
    if (Object.values(next).some(Boolean)) settle(false, date);
    last = date;

    const whoAt = cols ? cols.flatMap((c, i) => (c === 'who' ? [i] : [])).sort((a, b) => Number(/^vor/i.test(headings[b])) - Number(/^vor/i.test(headings[a]))) : [];
    // the name often only stands in the first of its lines
    lastWho = sender || whoAt.map((i) => row[i]?.trim()).filter(Boolean).join(' ') || lastWho;
    if (!cols && at > 0) beside = row.slice(0, at).filter((c) => /^\p{L}[\p{L} .,'’-]+$/u.test(c) && c.replace(WEEKDAY, '')).join(' ') || beside;

    if (cols && columnPeople) {
      for (const who of new Set(columnPeople.filter(Boolean))) {
        const own = cols.map((c, i) => (columnPeople![i] === who ? c : null));
        if (row.some((c, i) => own[i] && AWAY.test(c.trim()))) part.absent.push({ person: who, beside: '', date });
        else take(who, date, line, columnSpans(row, own), true);
      }
      continue;
    }
    const got = cols ? columnSpans(row, cols) : looseSpans(row.flatMap((c, i) => (i === at ? [day?.rest ?? c] : i < at ? [] : [c])));
    const away = row.some((c, i) => i !== at && !whoAt.includes(i) && AWAY.test(c.trim()));
    if (away || (!cols && AWAY_WORD.test(others.join(' ')))) {
      const works = 'spans' in got;
      if (works) out.unread.push({ text: line, why: away ? 'zählt nicht als Arbeit' : 'Arbeit oder Abwesenheit unklar' });
      if (away || !works) part.absent.push({ person: lastWho, beside, date });
      continue;
    }
    take(lastWho, date, line, got, !!cols);
  }

  // in front of the date can also stand a place or a customer: names are known ones, or belong to shifts at the same time
  const filled = parts.filter((p) => !(!p.shifts.length && !p.absent.length));
  const loose = filled.flatMap((p) => p.shifts.filter((s) => s.beside && !NOBODY.test(s.beside)));
  const namesBeside = loose.some((s) => isName(s.beside)) || apart(loose);
  const owner = (x: { person: string; beside: string }) => x.person || (namesBeside && !NOBODY.test(x.beside) ? x.beside : '');

  // the person of a part goes on in the next one, until the same days come again
  const seen = new Map<string, Set<ISODate>>();
  let who = '';
  filled.forEach((p, i) => {
    const days = new Set(p.shifts.filter((s) => !owner(s)).map((s) => s.date));
    if (p.name) who = p.name;
    else if (days.size) {
      const again = [...days].some((d) => seen.get(who)?.has(d));
      if (again && !hasLabel && isWho(p.title)) {
        // then the titles are the names, also those before
        let before = '';
        if (!who) for (const q of filled.slice(0, i)) before = q.name ||= (isWho(q.title) && q.title) || before;
        who = p.name = p.title;
      } else {
        if (again) out.mixed = true;
        else if (i && !hasLabel && who && isWho(p.title) && p.title.includes(' ')) out.unread.push({ text: p.title, why: 'nicht als Name erkannt' });
        p.name = who;
      }
    }
    seen.set(who, new Set([...(seen.get(who) ?? []), ...days]));
  });
  for (const p of filled) {
    for (const { beside: _, ...s } of p.shifts.map((s) => ({ ...s, person: owner(s) || p.name }))) out.shifts.push(s);
    for (const a of p.absent) out.absent.push({ person: owner(a) || p.name, date: a.date });
  }
  oneSpelling(out);
  out.mixed ||= overlapping(out.shifts.filter((s) => !s.person));
  return out;
}

/** "Anna Huber", "Huber Anna" and "Huber, Anna" are one person, unless they have worked on the same days. */
function oneSpelling(sheet: ReadSheet): void {
  const days = new Map<string, Set<ISODate>>();
  for (const s of sheet.shifts) days.set(s.person, (days.get(s.person) ?? new Set()).add(s.date));
  const known = new Map<string, string>();
  const spelling = new Map<string, string>();
  const names = [...new Set([...sheet.shifts, ...sheet.absent].map((x) => x.person))];
  // "Anna Huber" before "Huber, Anna" and "anna huber"
  for (const n of [...names].sort((a, b) => Number(a.includes(',') || !CAPITAL.test(a.split(' ')[0])) - Number(b.includes(',') || !CAPITAL.test(b.split(' ')[0])))) {
    const key = n.normalize('NFC').toLowerCase().split(/[\s,]+/).filter(Boolean).sort().join(' ');
    const first = known.get(key);
    if (first === undefined) known.set(key, n);
    else if (n.toLowerCase() === first.toLowerCase() || ![...(days.get(n) ?? [])].some((d) => days.get(first)?.has(d))) spelling.set(n, first);
  }
  for (const x of [...sheet.shifts, ...sheet.absent]) x.person = spelling.get(x.person) ?? x.person;
}

const atOnce = (a: ListedShift, b: ListedShift) => minutes(a.start) < minutes(b.start) + gross(b.start, b.end) && minutes(b.start) < minutes(a.start) + gross(a.start, a.end);
/** Different names beside shifts at the same time. */
function apart(shifts: Array<ListedShift & { beside: string }>): boolean {
  const byDay = new Map<ISODate, typeof shifts>();
  for (const s of shifts) byDay.set(s.date, [...(byDay.get(s.date) ?? []), s]);
  return [...byDay.values()].some((day) => day.some((a, i) => day.slice(i + 1).some((b) => a.beside !== b.beside && atOnce(a, b))));
}
/** Several long shifts at the same time, on more than one day or on most of them. */
function overlapping(shifts: ListedShift[]): boolean {
  const byDay = new Map<ISODate, ListedShift[]>();
  for (const s of shifts) if (gross(s.start, s.end) >= 120) byDay.set(s.date, [...(byDay.get(s.date) ?? []), s]);
  const days = [...byDay.values()].filter((day) => day.some((a, i) => day.slice(i + 1).some((b) => atOnce(a, b))));
  return days.length > 1 || (days.length > 0 && days.length * 2 >= byDay.size);
}

const hasLength = (s: string) => (s.match(/\d+/g) ?? []).some((n) => Number(n) > 0);
/** "November" without a year: the last one that has begun. */
const yearOf = (month: number, today: ISODate) => Number(today.slice(0, 4)) - (isoDateFromYMD(Number(today.slice(0, 4)), month, 1) > today ? 1 : 0);
