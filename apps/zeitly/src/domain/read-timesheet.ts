/**
 * Reads a timesheet the way people have it, as text copied from a spreadsheet, a chat or a note. What cannot be read is
 * named, never left out in silence: the result is shown to somebody who relies on it.
 */
import { isFirstName } from './first-names';
import { NO_RESULT } from './read-xlsx';
import { parseCsv, parseDate, parseEndTime, parseTime } from './read-text';
import { addDays, isoDateFromYMD, isoWeekday } from './time';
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
  /** What may be names, where the list does not bear it out. Somebody has to say so before the result counts. */
  maybe: string[];
}

export const MAX_LINES = 20_000;
const MAX_LINE = 2_000;

const MONTH = /(?<!\p{L})(j[äa]nner|januar|feb(?:er|ruar)|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember|(?:jän|jan|feb|mär|mrz|apr|jun|jul|aug|sept?|okt|nov|dez)(?=\.?\s*\d))(?!\p{L})/iu;
const MONTH_YEAR = new RegExp(`${MONTH.source}\\.?\\s*(20\\d{2})`, 'iu');
/** After the number of a day also short: "2. Nov". */
export const MONTH_WORD = /^(?:j[äa]n(?:ner|uar)?|feb(?:er|ruar)?|m[äa]e?rz?|mrz|apr(?:il)?|mai|juni?|juli?|aug(?:ust)?|sept?(?:ember)?|okt(?:ober)?|nov(?:ember)?|dez(?:ember)?)$/i;
const MONTH_STARTS = ['j', 'f', 'm', 'ap', 'mai', 'jun', 'jul', 'au', 's', 'o', 'n', 'd'];
export const monthNo = (name: string) => ((n) => (/^j[aä]n/.test(n) ? 1 : /^m(ä|ae|a)?rz?$/.test(n) ? 3 : MONTH_STARTS.findIndex((x, i) => i !== 0 && i !== 2 && n.startsWith(x)) + 1))(name.toLowerCase());
const WEEKDAY = /^(?:(?:mo|di|mi|do|fr|sa|so)(?:\.|(?=[\s,]|$))|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|sonnabend)[\s,.]*/i;
const TOTAL = /^(?:summe|gesamt|total|übertrag|saldo)(?!\p{L})/iu;
/** Below the times of a person, with the days as headings. */
const SUMS = /^(?:summe|gesamt|total|übertrag|saldo|stunden|std|soll|ist)(?!\p{L})/iu;
const DAY_NAMES = ['mo', 'di', 'mi', 'do', 'fr', 'sa', 'so'];
const WEEK = /^(?:soll|ist|woche|kw)(?!\p{L})/iu;
const WHO = /^(?:mitarbeiter(?:[:*/]?in)?|(?:dienst|arbeit)nehmer(?:[:*/]?in)?|(?:vor- und )?(?:nach|zu|familien)?name|person)(?!\p{L})(?:\s+(?:(?:des|der|d\.)\s+\p{L}+|(?:dienst|arbeit)nehmer|mitarbeiter)(?:[:*/]?in)?(?!\p{L}))?\s*:?\s*/iu;
const AWAY = /^(?:urlaub(?:s?tage?)?|krank(?:enstand|meldung)?|zeitausgleich|za|pflege(?:urlaub|freistellung)|sonderurlaub|betriebsurlaub)(?!\p{L})|^[uk]$/iu;
const AWAY_WORD = /(?<!\p{L})(?:urlaub|krank(?:enstand)?|zeitausgleich|pflegeurlaub|pflegefreistellung|sonderurlaub|betriebsurlaub)(?!\p{L})/iu;
const NOTHING = /^[-–—\s]*$/;
/** Who signs, checks or pays is not the person whose times these are. */
const OTHERS = /(?:dienst|arbeit|auftrag)geber|vorgesetzt|unterschrift|unterzeichn|(?:ge|über)prüf|genehmigt|freigegeben|freigabe|kontroll|erstellt|gedruckt|verantwortlich|bearbeite|bauleit|(?<!\p{L})(?:leitung|chef(?:in)?|kunden?(?:nummer|nr)?|inhaber(?:in)?|firma)(?!\p{L})/iu;
/** Companies and building sites, also with somebody's name in them. */
const COMPANY = /(?<!\p{L})(?:\p{L}{3,}erei|gmbh|kg|og|e\. ?u\.?|café|cafe|gast(?:haus|hof|stätte)|wirtshaus|autohaus|kaufhaus|hotel|restaurant|pizzeria|imbiss|praxis|ordination|apotheke|friseur|salon|verein|baustelle|filiale|standort|projekt|objekt|abteilung)(?!\p{L})/iu;
/** Places, parts of the day and of a table: no person, unless a first name stands beside the word. */
const THING = /(?<!\p{L})(?:büro|home.?office|telearbeit|außendienst|innendienst|küche|werkstatt|montage|service|kasse|theke|verkauf|zentrale|(?:erste|zweite|dritte|vierte|fünfte|letzte)r?|\p{L}*woche|\p{L}*dienst|\p{L}*schicht|(?!(?:mon|diens|donners|frei|sams|sonn)tag)\p{L}*tag|\p{L}*tage|\p{L}*stunden|arbeit|arbeitszeit|bereitschaft|\p{L}*fahrt|fahrzeit|regie|akkord|block|vm|nm|[ivx]+|zeiten|bemerkung|notiz|summe|gesamt|team|personal\p{L}*|vollzeit|teilzeit|zeitraum|fortsetzung|kollektivvertrag|kv|\p{L}*abrechnung|monat\p{L}*|kostenstelle|\p{L}*konto|dienste|\p{L}{3,}plan|danke|tel|telefon|quelle|stand|(?:roh|um|neu|aus|zu)?bau)(?!\p{L})/iu;
/** Towns a list may be from. Many are family names, too: only where nothing else stands beside them. */
const TOWN = /^(?:wien|graz|linz|salzburg|innsbruck|klagenfurt|villach|wels|st\.? ?pölten|dornbirn|steyr|feldkirch|bregenz|leoben|krems|eisenstadt|traun|amstetten|kapfenberg|hallein|kufstein|baden|mödling|schwechat|österreich)$/iu;
/** The same, but there are people called Freitag, Früh or Lager. */
const ALSO_NAME = /(?<!\p{L})(?:(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|werk|lager|teil|seite|blatt|liste|tour|plan|soll|ist|früh|spät|vormittags?|mittags?|nachmittags?|abends?|morgens?|nachts?)(?!\p{L})/iu;

type Column = 'date' | 'who' | 'from' | 'to' | 'span' | 'break' | 'breakFrom' | 'breakTo' | 'total';
export function columnOf(heading: string): Column | null {
  const h = heading.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/(^|[^\p{L}])(soll|plan|geplant)($|[^\p{L}])/u.test(h)) return null;
  const from = /(^|[^\p{L}])(von|start|kommen|kommt|anfang|ein|clock.?in|check.?in)($|[^\p{L}])|beginn|startzeit|(dienst|arbeits)anfang|^ab$/u.test(h);
  const to = /(^|[^\p{L}])(bis|ende|end|gehen|geht|stopp?|aus|clock.?out|check.?out)($|[^\p{L}])|(dienst|arbeits|pausen)ende|endzeit/u.test(h);
  if (/pause|unterbrechung|jause|^mittag|^break/.test(h)) return from && to ? 'break' : from ? 'breakFrom' : to ? 'breakTo' : 'break';
  if (from && to) return 'span';
  if (from) return 'from';
  if (to) return 'to';
  if (/^(datum|date|tag|arbeitstag|tag\/datum|datum\/tag)$/.test(h)) return 'date';
  if (/^(ma|mitarbeiter|dienstnehmer|arbeitnehmer|kolleg|employee|(vor|nach|zu|familien)?name|vor- und|person)(?!al)/.test(h) && !/nr|nummer|^ma./.test(h)) return 'who';
  if (/stunden|std|dauer|summe|gesamt|netto|arbeitszeit|^(uhr|dienst)?zeit(en)?$|^ist/.test(h) && !/über|mehr|saldo|plus|minus|konto|nacht|sonn|feier/.test(h)) return 'total';
  return null;
}

/** Where a list has no names: the number or the address of the person. */
export const KEY = /^(?:pers(?:onal|\.)?[-. ]?(?:nr|nummer|no|id)|(?:mitarbeiter|ma|dienstnehmer|dn|employee|karten?|ausweis)[-. ]?(?:nr|nummer|no|id)|p\.?-?nr|e-?mail(?:[-. ]?adresse)?|(?:user|login)(?: ?name)?|benutzer(?:name)?)\.?$/i;
/** Columns of a table by its headings: "Startdatum | Startzeit | Enddatum | Endzeit" has one day and two times. */
function columnsOf(row: string[], keyed: (i: number) => boolean = () => true): Array<Column | null> {
  const found = row.map(columnOf);
  for (const c of ['from', 'to'] as const) {
    const at = found.flatMap((x, i) => (x === c || (!x && c === 'from' && /^start.?dat/i.test(row[i])) || (!x && c === 'to' && /^end.?dat/i.test(row[i])) ? [i] : []));
    const days = at.filter((i) => /dat(?:um|e)/i.test(row[i]));
    if (days.length && days.length < at.length) for (const i of days) found[i] = c === 'from' && !found.includes('date') ? 'date' : null;
  }
  if (!found.includes('who')) row.forEach((h, i) => !found[i] && KEY.test(h.trim()) && !found.includes('who') && keyed(i) && (found[i] = 'who'));
  return found;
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
  if (/^\d{1,2}\.\s?\d{1,2}\.\s?\d{2,4}$|^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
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

/** What a house number stands behind, and a hall just as well as the hours in it. */
const HALL = /(?:platz|(?<!\p{L})(?:haus|halle|raum|zimmer|box|tor)) *$/iu;
/** What a house number stands behind. */
const ADDRESS = /(?:stra(?:ß|ss)e|str\.?|gasse|g\.|weg|platz|allee|ring|ufer|zeile|(?<!\p{L})(?:top|stiege|tür|haus|hausnr\.?|nr\.?|nummer|stock|halle|km|pos\.?|position|seite|raum|zimmer|box|tor|kai)) *$/iu;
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
/** What our own template says beside a day. */
const HINTS = /pause unter \d+ minuten\.?|pause prüfen\.?|mehr als \d+ stunden\.?|weniger als \d+ stunden ruhe\.?|beginn oder ende fehlt\.?/gi;
function looseSpans(cells: string[]): Spans {
  const wrong = cells.find((c) => CELL_ERROR.test(c.trim()));
  if (wrong) return { why: cellError(wrong.trim()) };
  // "7:00 16:00 | 12:00 12:30" is a break within the day, "7:00 13:00 | 12:00 17:00" could be read either way
  const pairs = cells.flatMap((c) => (TWO_TIMES.test(c.trim()) ? [(c.match(/\d{1,2}[:.]\d{2}/g) ?? []).slice(0, 2).map((x) => minutes(clock(x) ?? '00:00'))] : []));
  if (pairs.some(([a, b], i) => i > 0 && !(a >= pairs[i - 1][1] && b > a) && !(a > pairs[0][0] && b > a && b < pairs[0][1]))) return { why: SEVERAL };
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
    .replace(HINTS, ' ')
    .replace(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g, ' ')
    .replace(new RegExp(`(?:pause|mittag|jause|p\\.)\\s*:?\\s*(${LENGTH})|(${WITH_UNIT})\\.?\\s*(?:pause|mittag|jause)(?!\\p{L})|(\\d+\\s*min)(?:uten)?\\.?(?!\\p{L})`, 'giu'), (all, a, b, c, at, whole) => {
      // "7-12, Pause, 13-17": what begins after the work before it is work again
      const from = new RegExp(`^(${PIECE})\\s*(?:-|–|bis)`, 'i').exec(a ?? '');
      const before = new RegExp(`(?:-|–|bis)\\s*(${PIECE})(?:\\s*uhr)?[^\\d]*$`, 'i').exec(whole.slice(0, at));
      // "7-12, Mittag 12-13, 13-17": the gap says it already
      const next = before && new RegExp(`^[^\\d]*(${PIECE})\\s*(?:uhr|h)?\\s*(?:-|–|bis)\\s*\\d`, 'i').exec(whole.slice(at + all.length));
      const [ends, goesOn] = [before && clock(before[1]), next && clock(next[1])];
      if (ends && goesOn && minutes(goesOn) > minutes(ends) && minutes(goesOn) - minutes(ends) >= (pauseLength(a ?? b ?? c) ?? 1440)) return ' ';
      if (from && ends && minutes(clock(from[1]) ?? '00:00') >= minutes(ends)) return ` ${a} `;
      return add(a ?? b ?? c);
    })
    .replace(/keine pause|ohne pause/gi, () => add('0'));
  const spans: Array<[string, string]> = [];
  const behindWord: typeof spans = [];
  let inHall = false;
  const TIME = String.raw`\d{1,2}(?:[:.]\d{2})?|(?!20[2-9]\d)[0-2]\d[0-5]\d`;
  rest = rest.replace(new RegExp(`(?<![\\d.,:])(${TIME})\\s*(?:h|uhr)?\\s*(?:-|–|—|bis)\\s*(${TIME})(?![\\d:]|[.,]\\d)`, 'gi'), (all, a, b, at, whole) => {
    // "Hauptstraße 12-14", "Top 8-9"
    const bare = !/[:.]|\d{4}|uhr/i.test(all) && !/^ ?(?:uhr|h)(?!\p{L})/iu.test(whole.slice(at + all.length));
    const start = clock(a);
    const end = start && clock(b, start);
    if (bare && ADDRESS.test(whole.slice(0, at))) {
      const last = spans[spans.length - 1];
      if (HALL.test(whole.slice(0, at)) && start && end && last && minutes(start) >= minutes(last[1]) && gross(start, end) >= 60) inHall = true;
      return all;
    }
    if (!start || !end) return all;
    if (bare && /\p{L} *$/u.test(whole.slice(0, at)) && !/(?<!\p{L})(?:und|u|dann|von|mittags?|jause) *$/iu.test(whole.slice(0, at))) behindWord.push([start, end]);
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
  // "7:00-16:00 Franz-Josefs-Kai 12-14": a break or a house number
  if (inHall || behindWord.some(([a, b]) => spans.some(([x, y]) => gross(x, a) < 1440 && gross(x, a) + gross(a, b) < gross(x, y)))) return { why: 'Pause oder Hausnummer unklar' };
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

/** What spreadsheets write instead of a result; "#Umbau" is a remark. */
const CELL_ERROR = new RegExp(`^(?:${NO_RESULT}|#(?:REF!?|BEZUG!?|VALUE!?|WERT!?|NAME\\?|DIV/0!?|N/A|NV|NUM!?|ZAHL!?|NULL!?|SPILL!?|ÜBERLAUF!?|CALC!?|KALK!?|FIELD!?|FELD!?|#+))$`, 'i');
const cellError = (text: string) => (text === NO_RESULT ? 'Formel ohne Ergebnis: Datei in Excel öffnen und speichern' : 'Fehler in einer Zelle');
/** "7:00 13:00" below one heading. */
const TWO_TIMES = /^\d{1,2}[:.]\d{2}[\s/,;+]+\d{1,2}[:.]\d{2}(?![\d.])/;
const SEVERAL = 'mehrere Uhrzeiten in einer Zelle';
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
    if (c && c !== 'total' && c !== 'date' && c !== 'who' && text.startsWith('#')) bad = cellError(text);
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
    } else if ((c === 'from' || c === 'to') && TWO_TIMES.test(text)) {
      bad = SEVERAL;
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
/** "Maria von Trapp" */
const PARTICLE = /^(?:von|van|vom|zu|zum|der|den|de|del|di|da|dos|el|al|ben|bin|und)$/;
const wordsOf = (s: string) => s.trim().split(/\s+/);
const written = (words: string[]) => words.length <= 5 && CAPITAL.test(words[0]) && words.every((w, i) => CAPITAL.test(w) || (i > 0 && PARTICLE.test(w)));
/** "Anna", "Anna Huber" or "Huber Anna": at least one word is a first name we know. */
export const isName = (s: string): boolean => ((words) => written(words) && !words.every((w) => MONTH_WORD.test(w)) && words.some(isFirstName))(wordsOf(s));
const isThing = (s: string) => COMPANY.test(s) || THING.test(s) || (ALSO_NAME.test(s) && !wordsOf(s).some((w) => isFirstName(w) && !ALSO_NAME.test(w)));
const capital = (s: string) => s.replace(/(?<!\p{L})\p{Ll}/gu, (c) => c.toUpperCase());
/** Somebody who may be named: no company, no place, no boss. */
const isWho = (s: string) => ((words) => written(words) && !isThing(s) && !OTHERS.test(s) && !words.some((w) => MONTH_WORD.test(w) && !isFirstName(w)))(wordsOf(s));
/** "1. Lena Berger (Lehrling)", "Lena Berger 38,5 Std", "Lena Berger / Service" */
const cleaned = (s: string) =>
  s
    .replace(/\([^)]*\)?|["„“”]/g, ' ')
    .replace(/^\s*\d+[.)]?\s+(?=\p{L})/u, '')
    .replace(/\s+\/.*$|\s+\d+(?:[.,]\d+)?\s*(?:std|stunden|h|wochenstunden|%)(?!\p{L}).*$/iu, '')
    .replace(/[\s,;:.–-]+$/, (end) => (/\p{L}\.$/u.test(s.trim()) && end.startsWith('.') ? '.' : ''))
    .replace(/\s+/g, ' ')
    .trim();
const UNTIL = /^\s*(?:-|–|bis)\s*\d{1,2}\.\d{1,2}\./;
/** "Lena Berger, geb. 1.2.1990", "Zeitraum 1.11. - 30.11.2026 Lena Berger" */
const withoutDates = (s: string) =>
  s
    // "KW 45/2026", "Q4 2026", "01.-30. November", "erstellt am 1.12.2026", but not "erstellt am 1.12.2026 von Paul"
    .replace(/(?<![\p{L}\d])(?:(?:kalender)?woche|kw)\.?\s*\d{1,2}(?:\s*(?:-|–|\/|bis)\s*(?:kw\s*)?\d{1,2}(?!\d))?(?:\s*[/.-]?\s*20\d{2})?(?!\d)|(?<![\p{L}\d])q[1-4](?:\s*\/?\s*20\d{2})?(?!\d)|(?<!\d)\d{1,2}\.\s*(?:-|–|bis)\s*\d{1,2}\.\s*(?=\p{L})|(?:erstellt|gedruckt|ausgedruckt)\s*(?:am|:)?\s*\d{1,2}\.\s?\d{1,2}\.\s?\d{2,4}(?!\s*(?:von|durch|,|\d))/giu, ' ')
    .replace(/[\s,;(–-]*(?:(?<!\p{L})(?:geb|geboren|eintritt|seit|ab|vom?|bis|zeitraum|periode|stand|am|datum)\.?:?\s*)*(?:\d{1,2}\.\s?\d{1,2}\.(?:\s?(?:\d{4}|\d{2})(?!\d))?|\d{4}-\d{2}-\d{2}|\[?(?<![\d.])(?:0?[1-9]|1[0-2])[./]\s?20\d{2}(?!\d)\]?)\)?/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** What could be somebody's name, though no first name in it is known: only somebody who knows the people can tell. */
function candidate(text: string): string {
  const s = cleaned(text);
  const words = wordsOf(s.replace(/ \d+$/, ''));
  const named = words.some((w) => isFirstName(w) || isFirstName(w[0]?.toUpperCase() + w.slice(1)));
  if (/www\.|\p{L}\.\p{Ll}{2,3}$/u.test(s)) return '';
  if (!/^\p{L}[\p{L} .'’-]+(?: \d+)?$/u.test(s) || words.length > 5 || / \d{3,}$/.test(s) || COMPANY.test(s) || OTHERS.test(s) || AWAY_WORD.test(s) || (!named && columnOf(s))) return '';
  // "Xhevdet Freitag": somebody, or the Friday of somebody
  const surname = words.length === 2 && ALSO_NAME.test(words[1]) && !ALSO_NAME.test(words[0]) && !THING.test(s);
  // "krasniqi", as typed on a phone
  const small = words.length < 4 && s === s.toLowerCase();
  if (!named && (TOWN.test(s) || (isThing(s) && !surname) || (!written(words) && !small) || words.some((w) => MONTH_WORD.test(w)))) return '';
  return words.every((w) => MONTH_WORD.test(w)) ? '' : s;
}
/** Whose list it is, from a title such as "Tischlerei Holzer, Lena Berger". */
function nameIn(cell: string): string {
  const turned = /^(\p{Lu}[\p{L}'’-]+), ?(\p{Lu}[\p{L}'’-]+)$/u.exec(cell.trim());
  if (turned && isFirstName(turned[2]) && !isFirstName(turned[1])) return `${turned[2]} ${turned[1]}`;
  return cell.split(/[,;:–|]\s*|\s-\s/).find((x) => isName(x) && isWho(x.trim()))?.trim() ?? '';
}

/** "Name: Lena Berger   Personalnr: 17", "Name: | Berger | Vorname: | Lena". What stands behind a label is a name, however it looks. */
function labelled(row: string[]): { name: string; given: string } {
  const value = (label: RegExp) => {
    const at = row.findIndex((c) => label.test(c.trim()));
    if (at < 0) return '';
    const cell = row[at].trim();
    if (OTHERS.test(cell.split(':')[0])) return '';
    const own = cell.replace(label, '');
    const colon = cell.includes(':');
    if (!colon && /^\d+$/.test(own)) return cell; // "Mitarbeiter 1"
    const beside = own ? '' : (row.slice(at + 1).find((c) => c.trim()) ?? '');
    // "Lena Berger, geb. 1.2.1990", "Lena Berger 1.11.2026 - 30.11.2026"
    const text = (own || beside)
      .split(/\s{2,}|\s+\p{L}[\p{L}.-]*\s*:/u)[0]
      .replace(/[\s,;(–-]*(?:(?:geb|geboren|eintritt|seit|ab|vom?|zeitraum|stand)\.?(?:\s+am)?\s+)?\d{1,2}\.\s?\d{1,2}\..*$/iu, '')
      .trim();
    if (!text || /\d{1,2}[:.]\d{1,2}/.test(text) || (beside && (columnOf(beside) || WEEKDAY.test(beside)))) return '';
    const month = MONTH.exec(text);
    const cut = cleaned(month && month.index && /\d/.test(text.slice(month.index)) ? text.slice(0, month.index) : text).replace(/ 20\d{2}$/, '');
    const name = nameIn(cut) || (/^\p{L}+, ?\p{L}+$/u.test(cut) ? cut : cut.split(/[,;]/)[0].trim());
    if (!colon && !beside && !nameIn(name) && !isWho(name)) return '';
    return /^(?:\p{L}|\d+$)/u.test(name) && (colon || !columnOf(name)) ? name : '';
  };
  return { name: value(WHO), given: value(/^vorname\s*:?\s*(?!\p{L}*name)/iu) };
}

/** The person a text names above its times, behind a label or as a title with a known first name. */
export function titledName(text: string): string {
  const rows = text.split('\n', 12).map((l) => l.split('\t'));
  const label = rows.map(labelled).find((x) => x.name || x.given);
  if (label) return label.given && !label.name.includes(' ') ? `${label.given} ${label.name}`.trim() : label.name;
  return rows.length === 1 && isName(text) && isWho(text) ? text : '';
}

/** One table for several people side by side: whose column it is, by its heading or the row above. */
function peopleOfColumns(headings: string[], cols: Array<Column | null>, above: string[], people: boolean | null, ask: (names: string[]) => void): string[] | null {
  const times = (i: number) => cols[i] === 'from' || cols[i] === 'to' || cols[i] === 'span';
  if (cols.filter((c) => c === 'from' || c === 'span').length < 2) return null;
  const own = headings.map((h) => h.replace(/(?<!\p{L})(?:von|bis|start|ende|beginn|kommen|gehen|pause|stunden|std|uhrzeit|zeit)(?!\p{L})|[():.-]/giu, ' ').trim().replace(/\s+/g, ' '));
  let last = '';
  const over = headings.map((_, i) => (last = above[i]?.trim() || last));
  for (const names of [own, over]) {
    const all = [...new Set(names.filter((n, i) => times(i) && n))];
    const known = all.some((n) => isName(capital(n)));
    if (all.length < 2 || all.some((n) => isThing(n) || OTHERS.test(n)) || !(known || all.every((n) => isWho(capital(n))))) continue;
    if (!known && !people) {
      if (people === null) ask(all);
      return null;
    }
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
const AHEAD: Record<string, number> = { vorgestern: -2, gestern: -1, heute: 0, morgen: 1, übermorgen: 2 };
/** "heute 7-16, morgen 6-14": the times of a message by their day. "bis morgen" and "morgen frei" move nothing. */
function timesOfDays(message: string): Array<[number, string]> {
  const parts = message.split(/(?<!\p{L})(vorgestern|gestern|heute|übermorgen|(?<!(?:gute[nr]?|heute|gestern|jeden|am|bis) )morgen)(?!\p{L})/iu);
  const times = /\d{1,2}(?:[:.]\d{2})?\s*(?:uhr|h)?\s*(?:-|–|bis)\s*\d|\d{1,2}[:.]\d{2}/i;
  const own: Array<[number, string]> = [];
  for (let i = 1; i < parts.length; i += 2) {
    const before = times.exec(parts[i + 1]);
    if (before && !/(?<!\p{L})(?:frei|nicht|kein\p{L}*|urlaub|krank|weiter)(?!\p{L})|[.!]\s/iu.test(parts[i + 1].slice(0, before.index))) own.push([AHEAD[parts[i].toLowerCase()], parts[i + 1]]);
  }
  if (own.length) return own;
  // "7-16 gestern", "7-16 Uhr morgen"
  const behind = parts.length === 3 && times.test(parts[0]) && (/gestern/i.test(parts[1]) || /\d\s*(?:uhr|h)?\s*$/i.test(parts[0])) ? AHEAD[parts[1].toLowerCase()] : 0;
  return [[behind, message]];
}
/** "7:00-13:00 Anna", "7-13 Uhr - Lena Berger, Service", "7-13 8,5 Std Anna/Eva", "7-13 anna": who stands behind the times. */
function behindTimes(text: string): string {
  const rest = /\d\s*(?:(?:uhr|h|std|stunden|min(?:uten)?)(?!\p{L})\.?)?[\s,(–-]+([^\d]+)$/iu.exec(text)?.[1].replace(/\)$/, '').trim() ?? '';
  const both = rest.split(/\s*[/&+]\s*/);
  if (both.length > 1 && both.every((x) => isName(x))) return both.join(' und ');
  const name = rest.split(/\s*[,;(]\s*|\s+[-–]\s+/)[0];
  if (isFirstName(capital(name)) && !/\s/.test(name)) return name;
  return /^(?:(?:fr|hr)\. ?|(?:frau|herr) )?\p{Lu}[\p{L}.'’-]+(?: \p{Lu}[\p{L}.'’-]+){0,2}$/iu.test(name) && /^\p{Lu}/u.test(name) ? name : '';
}
/** Times with AM and PM, and messages copied out of WhatsApp: who has sent it, and on which day. */
const plain = (text: string): string =>
  (/\d\s*p\.?m\b/i.test(text) ? text.replace(/(?<!\d)(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b\.?/gi, (_, h, m, half) => `${(Number(h) % 12) + (/p/i.test(half) ? 12 : 0)}:${m ?? '00'}`) : text).replace(
    /^\u200e?(?:\[(\d{1,2}\.\d{1,2}\.\d{2,4}),? \d{1,2}:\d{2}(?::\d{2})?\]|(\d{1,2}\.\d{1,2}\.\d{2,4}),? \d{1,2}:\d{2}(?::\d{2})? [-–]) ([^:\n\t]{0,40}[^:\n\t\d ][^:\n\t]{0,40}|\+[\d ]{8,20}): (.*)$/gm,
    (_, inBrackets, before, who, message) => {
      const sent = inBrackets ?? before;
      const day = parseDate(sent);
      const from = `${SENDER}${who.replace(/^~\s*/, '')}\t`;
      if (!day || /^\D{0,15}\d{1,2}\.\s?(?:\d{1,2}\.|\p{L}{3})/u.test(message)) return `${from}${day ? message : `${sent} ${message}`}`;
      return timesOfDays(message).map(([ahead, times]) => `${from}${addDays(day, ahead)} ${times}`).join('\n');
    },
  );
/** "2.11. Anna 7-16, Paul 9-18": a line for each of them, where the names are known ones. */
function oneEach(line: string): string {
  if (line.length > 300 || line.includes('\t') || !/\d.*\p{L}.*\d/u.test(line)) return line;
  const day = /^\s*(?:\p{L}{2,10}[.,]?\s+)?\d{1,2}\.\s?\d{1,2}\.(?:\s?20\d{2})?[\s,:]+/u.exec(line)?.[0] ?? '';
  const people = Array.from(line.slice(day.length).matchAll(/(\p{Lu}[\p{L}.'’-]*(?: \p{Lu}[\p{L}.'’-]*)?):?\s+(\d[^\p{L}]*(?:(?:uhr|bis|h|min|pause)[^\p{L}]*)*)(?:und\s+)?/giu));
  if (people.length < 2 || people.map((p) => p[0]).join('') !== line.slice(day.length) || !people.every((p) => isName(p[1]))) return line;
  return people.map((p) => `${day}${day ? '\t' : ''}${p[1]}${day ? '\t' : ' '}${p[2].replace(/[\s,;]+$/, '')}`).join('\n');
}
/** Spreadsheets drop the last zero of a typed "7,30"; other times of the list tell that minutes are meant. */
function minutesBehindComma(rows: string[][]): string[][] {
  const cells = rows.flat();
  if (!cells.some((c) => /^\d{1,2},(?:15|45)$/.test(c)) || cells.some((c) => /^\d{1,2},(?:25|5|75)$/.test(c))) return rows;
  return rows.map((r) => r.map((c) => c.replace(/^(\d{1,2}),([1-4])$/, '$1,$20')));
}

/** Spreadsheets and databases write a day as "2.11.2026 00:00": no time at which somebody began, where the times stand beside it. */
function withoutMidnights(rows: string[][]): void {
  const MOMENT = /^((?:\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d{2}-\d{2}))\s+(\d{1,2}:\d{2})$/;
  const [cut, starts]: [Array<() => void>, string[]] = [[], []];
  for (const r of rows) {
    const cols = r.map(columnOf);
    if ((cols.includes('from') && cols.includes('to')) || cols.includes('span')) break; // headings tell what is what
    const at = r.flatMap((c, i) => (MOMENT.test(c.trim()) ? [i] : []));
    if (!at.length) continue;
    const times = at.map((i) => MOMENT.exec(r[i].trim())![2]);
    const strip = () => at.forEach((i) => (r[i] = MOMENT.exec(r[i].trim())![1]));
    const days = new Set(at.map((i) => MOMENT.exec(r[i].trim())![1])).size;
    if (at.length > 1) {
      if (times.every((t) => /^0?0:00$/.test(t)) && days === at.length && (at.length > 2 || !r[0].trim() || !!columnOf(r[0])) && r.every((c, i) => at.includes(i) || !/\d/.test(c))) strip();
      continue;
    }
    starts.push(times[0]);
    const others = r.slice(at[0] + 1).flatMap((c) => c.match(/(?<!\d)\d{1,2}[:.]\d{2}(?!\d)/g) ?? []);
    // "2.11.2026 00:00 | 6:00 | 0:30" did begin at midnight
    if (others.length > 1 && minutes(clock(others[1]) ?? '00:00') > 120) cut.push(strip);
  }
  if (starts.every((t) => /^0?0:00$/.test(t))) for (const strip of cut) strip();
}

/**
 * `month` ("2026-11") helps where the lines only have the number of the day; `today` gives dates without a year theirs.
 * `people`: whether the names in `maybe` are people, once somebody has said so.
 */
export function readTimesheet(text: string, today: ISODate, month: string | null = null, people: boolean | null = null): ReadSheet {
  const out: ReadSheet = { shifts: [], absent: [], unread: [], needsMonth: false, mixed: false, maybe: [] };
  const ask = (names: string[]) => void (out.maybe = [...new Set([...out.maybe, ...names])]);
  const lines = text.split(/\r?\n/, MAX_LINES);
  // a year with a column for every day is long, but not in one piece
  const tooLong = (l: string) => l.length > MAX_LINE && (l.length > 20 * MAX_LINE || l.split('\t').some((c) => c.length > MAX_LINE));
  for (const l of lines) if (tooLong(l)) out.unread.push({ text: `${l.slice(0, 80)} …`, why: 'Zeile zu lang' });
  const rows = minutesBehindComma(parseCsv(plain(usualDates(lines.filter((l) => !tooLong(l)).join('\n'))).split('\n').map(oneEach).join('\n')));

  // "2026-11-02T07:00:00": the time as people write it
  for (const r of rows) r.forEach((c, i) => /\d:\d{2}:\d{2}|\dT\d/.test(c) && (r[i] = c.replace(/(\d{4}-\d{2}-\d{2})T(?=\d{2}:)/g, '$1 ').replace(/(?<![\d:])(\d{1,2}:\d{2}):\d{2}(?:[.,]\d+)?(?:[+-]\d{2}:?\d{2})?(?![\d:Z])/g, '$1')));

  withoutMidnights(rows);

  let cols: Array<Column | null> | null = null;
  let headings: string[] = [];
  let columnPeople: string[] | null = null;
  /** Dates as headings, one line per person. */
  let across: Array<ISODate | null> | null = null;
  /** Its days are whole dates: a line with rising numbers below holds hours. */
  let acrossDates = false;
  let acrossWho = '';
  /** The minutes from the first to the last time of the line above, day by day. */
  let acrossSpans: number[] = [];
  let acrossHead: string[] = [];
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
    /** Its label has no name behind it: not the person above. */
    nobody?: boolean;
    shifts: Array<ListedShift & { beside: string; behind: boolean; tail: string }>;
    absent: Array<ReadSheet['absent'][number] & { beside: string }>;
  }
  /** A title, or the piece of it that may be somebody: "Xhevdet Krasniqi, Küche". */
  const titleOf = (text: string) => (/\s[-–]\s/.test(text) ? '' : candidate(text)) || (/[,;:|–]|\s-\s/.test(text) ? (text.split(/[,;:|–]\s*|\s-\s/).map((x) => (/^\p{Lu}/u.test(x.trim()) ? candidate(x) : '')).find(Boolean) ?? '') : '');
  /** The line above ended with "Geprüft von": what stands alone below it is no person of this list. */
  let signs = false;
  const parts: Part[] = [{ name: '', title: '', bare: false, shifts: [], absent: [] }];
  let part = parts[0];
  const empty = () => !part.shifts.length && !part.absent.length;
  /** The person in a column of names, and what stands in front of the date where there are no headings. */
  let lastWho = '';
  let beside = '';
  let onlyHere = false;
  let behind = false;
  /** What stands behind the times. */
  let tail = '';
  /** A line with nothing but the date: the times stand below. */
  let dayAlone = false;
  /** What was read above the next days. */
  let next = { name: '', given: '', guess: '', title: '', line: '', nobody: false };
  /** The table before had a name above it, and may go on below its headings once more. */
  let titledTable = false;
  // where a list says "Name:", every other name in it is somebody else's: the boss, a customer, a signature
  const hasLabel = rows.some((r) => labelled(r).name);
  const inMonths = new Set(Array.from(text.matchAll(/(?<![\d.])\d{1,2}\.\s?(\d{1,2})\.|\d{4}-(\d{2})-\d{2}/g), (m) => Number(m[1] ?? m[2])));
  /** "August Huber" is somebody, and so is "Anna Mai" above days in November. */
  const monthIsName = (s: string) => {
    const words = wordsOf(s);
    if (words.length !== 2 || !isName(s) || isThing(s) || OTHERS.test(s)) return false;
    return MONTH_WORD.test(words[0]) ? isFirstName(words[0]) : MONTH_WORD.test(words[1]) && inMonths.size > 0 && !inMonths.has(monthNo(words[1]));
  };
  const begin = (name: string, title: string, bare: boolean) => {
    if (empty()) [part.name, part.title, part.bare] = [name || part.name, title || part.title, bare];
    else parts.push((part = { name, title, bare, shifts: [], absent: [] }));
    lastWho = beside = '';
  };
  /** Days follow: whose are they? A name that only may be one counts when the list bears it out. */
  const settle = (header: boolean, date: ISODate | null) => {
    const { name, given, guess, title, line, nobody } = next;
    next = { name: '', given: '', guess: '', title: '', line: '', nobody: false };
    const said = given && !name.includes(' ') ? `${given} ${name}`.trim() : name;
    if (said) return begin(said, '', false);
    if (nobody && !empty()) {
      begin('', '', false);
      part.nobody = true;
      return;
    }
    const name1 = guess || title;
    if (name1) {
      const above = header || empty() || part.bare || !!(date && last && date <= last);
      if (guess && above && !hasLabel) return begin(guess, '', !header);
      // "Anna Geburtstag" between two days is a remark, or the next person
      if (!above && (hasLabel || !name1.includes(' '))) {
        out.unread.push({ text: line, why: 'nicht als Name erkannt' });
        return;
      }
      return begin('', name1, !header);
    }
    if (header) begin('', '', false);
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
    const full = /^(\d{4}-\d{2}-\d{2}|\d{1,2}\.\s?\d{1,2}\.\s?(?:\d{4}|(?!(?:[01]?\d|2[0-4])\s*(?:-|–|—|bis)\s*\d{1,2}(?:[:.]\d{2})?(?![\d.:]|\s*(?:-|–|bis)))\d{2})(?![\d:.])|\d{1,2}[/-]\d{1,2}[/-]\d{4})/.exec(s);
    if (full) return { date: parseDate(full[1].replace(/\s/g, '').replace(/^(\d{1,2})-(\d{1,2})-/, '$1.$2.')), rest: s.slice(full[1].length) };
    const short = /^(\d{1,2})\.\s?(\d{1,2})\.(?!\d(?!\d?\s*(?:-|–|bis)\s*\d))/.exec(s) ?? (only ? /^(\d{1,2})\.(\d{1,2})$/.exec(s) : null);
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
    got.spans.forEach(([start, end], i) => part.shifts.push({ person, beside, behind, tail, date, start, end, breakMinutes: i === longest ? got.pause && Math.min(got.pause, gross(start, end) - 1) : got.pause === null ? null : 0 }));
  };

  for (const [rowNo, row] of rows.entries()) {
    const line = row.filter(Boolean).join(' ').replace(SENDER, '').replace(/\s+/g, ' ');
    // the user who typed the list, or the number of the one person named above it, tells nothing new; the numbers of several do
    const titled: boolean = !!(next.name || next.given || next.guess) || titledTable;
    const found = columnsOf(row, (i) => !titled || (!/user|login|benutzer/i.test(row[i]) && new Set(rows.slice(rowNo + 1).map((r) => (r.some((c) => /\d{1,2}[:.]\d{2}/.test(c)) ? r[i]?.trim() : '')).filter(Boolean)).size > 1));
    const table = (found.includes('from') && found.includes('to')) || ((found.includes('span') || row.some((c) => /^(uhr|arbeits|dienst)?zeit(en)?$/i.test(c.trim()))) && (found.includes('date') || found.includes('who')));
    if (table && !/\d{1,2}[:.]\d{2}/.test(line)) {
      // "Pause von | bis"
      found.forEach((c, i) => c === 'to' && found[i - 1] === 'breakFrom' && /^(bis|ende)$/i.test(row[i].trim()) && (found[i] = 'breakTo'));
      // the sum of the breaks beside them
      if (found.filter((c) => c === 'break').length > 1) found.forEach((c, i) => c === 'break' && /summe|gesamt/i.test(row[i]) && (found[i] = null));
      titledTable = titled;
      settle(true, null);
      last = null;
      [cols, headings, across] = [found, row, null];
      columnPeople = peopleOfColumns(row, found, above, people, ask);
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
      [across, cols, acrossWho, acrossHead, acrossDates, acrossSpans] = [dates.map((d) => d?.date ?? null), null, '', row, true, []];
      continue;
    }
    const numbers = row.map((c) => dayIn(c, true));
    // a line of numbers without a label: the hours of the times above it, or something nobody can tell
    const nameless = acrossDates && first >= 0 && row.every((c, i) => !c.trim() || (!!across?.[i] && /^\d{1,2}(?:[.,:]\d{1,2})?$/.test(c.trim())));
    const fits = (c: string, i: number) => !hasLength(c) || hours(c.trim()).some((n) => n <= (acrossSpans[i] ?? 0) && n >= (acrossSpans[i] ?? 0) - 180);
    const sums: boolean = !!across && first >= 0 && (SUMS.test(row[first]) || (nameless && row.every(fits)));
    const bare: number[] = sums ? [] : numbers.flatMap((d, i) => (d?.bare ? [Number(/\d+/.exec(row[i])![0])] : []));
    if (bare.length > 2 && !numbers[0]?.bare && bare.every((n, i) => !i || n > bare[i - 1]) && bare.filter((n, i) => i && n === bare[i - 1] + 1).length > 1 && row.every((c, i) => numbers[i]?.bare || !/\d/.test(c))) {
      settle(true, null);
      // "9 | 10 | 11" below whole dates goes on in their month, or in the next
      const before: ISODate | null = acrossDates ? (across?.filter((d): d is ISODate => !!d).sort().pop() ?? null) : null;
      const [y, m] = before ? [Number(before.slice(0, 4)), Number(before.slice(5, 7)) + (bare[0] > Number(before.slice(8)) ? 0 : 1)] : [0, 0];
      if (!before && !context.month) out.needsMonth = true;
      const ofRow: Array<ISODate | null> = numbers.map((d, i) => (d?.bare && before ? calendar(m > 12 ? y + 1 : y, m > 12 ? 1 : m, Number(/\d+/.exec(row[i])![0])) : (d?.date ?? null)));
      [across, cols, acrossWho, acrossHead, acrossDates, acrossSpans] = [ofRow, null, '', row, !!before, []];
      continue;
    }

    const named = cols ? Math.max(cols.findIndex((c, i) => c === 'date' && /dat/i.test(headings[i])), cols.indexOf('date')) : -1;
    if (across && !dates[first]?.date && row.some((c, i) => across![i] && (hasLength(c) || AWAY.test(c.trim())))) {
      if (sums) continue;
      if (nameless) {
        out.unread.push({ text: line, why: 'Zahlen ohne Bezeichnung' });
        continue;
      }
      // also "Anna | Huber", and a second line of the same person without the name; a department is not part of the name
      const until = Math.max(across.findIndex((d) => d), 1);
      const all = row.slice(0, until).map((c, i) => ({ text: c.trim(), head: acrossHead[i]?.trim() ?? '' })).filter((c) => c.text);
      // "Anna | VM", and below it " | NM"
      const front = all.length > 1 || acrossWho ? all.filter((c) => !/^(?:vm|nm|(?:vor|nach)?mittags?|vormittags?|nachmittags?)\.?$/i.test(c.text)) : all;
      const ofName = front.filter((c) => columnOf(c.head) === 'who');
      const parts = (ofName.length ? ofName : front.filter((c) => !c.head && /\p{L}/u.test(c.text))).sort((a, b) => Number(/^vor/i.test(b.head)) - Number(/^vor/i.test(a.head)));
      if (front.length) acrossWho = cleaned(parts.map((c) => c.text).join(' ')) || (parts.length ? parts : front).map((c) => c.text).join(' ');
      acrossSpans = [];
      across.forEach((date, i) => {
        if (date && AWAY.test(row[i]?.trim() ?? '')) part.absent.push({ person: acrossWho, beside: '', date });
        else if (date && hasLength(row[i] ?? '')) {
          const got = looseSpans([row[i]]);
          if ('spans' in got) acrossSpans[i] = got.spans.reduce((n, [a, b]) => n + gross(a, b), 0);
          take(acrossWho, date, `${acrossWho} ${row[i]}`.trim(), got, false);
        }
      });
      continue;
    }
    // "Anna: Mo 2.11. 7:00-16:00"
    const spoken = first >= 0 && !WHO.test(row[first]) ? /^(\p{L}[\p{L} .'’-]{1,40}):\s+(.*\d.*)$/u.exec(row[first]) : null;
    if (spoken && dayIn(spoken[2], false)) row.splice(first, 1, /^(datum|zeitraum|monat|von|stand|woche|abrechnung|periode|tag)/i.test(spoken[1]) ? '' : spoken[1], spoken[2]);
    // "Anna 3.11. 7-13 Uhr"
    const lead = !spoken && !cols && first >= 0 ? /^(\p{L}[\p{L} .'’-]{0,40}?),?\s+(?:(?:mo|di|mi|do|fr|sa|so)[.,]*\s+|(?<=,\s*)(?:\p{L}+tag|mittwoch),?\s+)?(\d{1,2}\.\s?(?:\d{1,2}\.|\p{L}{3}).*)$/iu.exec(row[first].replace(WEEKDAY, '')) : null;
    const leads = !!lead && !!dayIn(lead[2], false)?.date && !OTHERS.test(lead[1]) && 'spans' in looseSpans([dayIn(lead[2], false)!.rest, ...row.slice(first + 1)]);
    if (leads) row.splice(first, 1, lead![1].replace(/\s+(?:mo|di|mi|do|fr|sa|so)\.?$/i, ''), lead![2]);

    // the bare number of a day stands at the beginning of its line, any other date may stand further on
    const days = row.map((c) => dayIn(c, row.length > 1));
    const full = days.findIndex((d) => d && !d.bare);
    const at = named >= 0 ? named : full >= 0 ? full : days.findIndex((d, i) => !!d && i === first);
    let day = at >= 0 && !TOTAL.test(row[0]) ? days[at] : null;
    const others = row.map((c, i) => (i === at ? (day?.rest ?? c) : c)).filter(Boolean);
    const times = others.join(' ').replace(/\d{1,2}\.\s?\d{1,2}\.(?:\s?\d{2,4})?/g, ' ').match(/\d{1,2}[:.]\d{2}(?!\d)/g)?.length ?? 0;
    if (day && WEEK.test(row[0]) && at !== named && times < 2) day = null;
    // "Lena Berger | 27.12.2026", and a table below
    if (day && !cols && first < at && !times && !others.slice(1).join('').trim() && isName(row[first]) && isWho(row[first]) && rows.slice(rowNo + 1, rowNo + 5).some((r) => r.some((c) => columnOf(c) === 'date'))) day = null;
    // "Lena Berger | 1.11.2026 - 30.11.2026"
    if (day?.date && first < at && !times && UNTIL.test(day.rest)) {
      if (!month) context = { year: Number(day.date.slice(0, 4)), month: Number(day.date.slice(5, 7)) };
      day = null;
    }
    // "Name: | Lena Berger | Eintritt: | 1.3.2020"
    if (day && at !== named && !times && first < at && /:/.test(row[first]) && WHO.test(row[first])) day = null;

    // "2.11.2026" and below it "Anna 7-15"
    const under = !day && !cols && dayAlone && last && !TOTAL.test(line) && !OTHERS.test(line) ? /^(?:(\p{L}[\p{L} .'’-]{0,40}?):?\s+)?(\d.*)$/u.exec(line) : null;
    if (under && !('spans' in looseSpans([under[2]]))) under[2] = '';
    // a weekday is nobody, and may be another day than the one above
    if (!day && !cols && last && WEEKDAY.test(line) && /\d{1,2}[:.]\d{2}|\d\s*(?:-|–|bis)\s*\d/.test(line)) {
      if (DAY_NAMES[isoWeekday(last) - 1] !== line.slice(0, 2).toLowerCase()) {
        out.unread.push({ text: line, why: 'Datum nicht erkannt' });
        continue;
      }
      if (under) under[1] = '';
    }
    const off = !day && !cols && dayAlone && last ? /^(\p{L}[\p{L} .'’-]{0,40}?):?\s+(\p{L}+)$/u.exec(line) : null;
    if (off && last && AWAY_WORD.test(off[2]) && candidate(off[1])) {
      part.absent.push({ person: '', beside: off[1], date: last });
      continue;
    }
    if (day) dayAlone = !others.join('').trim();
    if (!day && !under?.[2]) {
      const summary = TOTAL.test(line) || WEEK.test(line);
      // a title: whose list it is, and of which month
      if (times < 2) {
        const label = labelled(row);
        const who = row.findIndex((c) => WHO.test(c));
        const free = withoutDates(line);
        const inName = !label.name && monthIsName(line);
        if (label.name) next = { ...next, name: label.name, given: label.given || next.given };
        else if (label.given) next.given = label.given;
        else if (/^[\s_.…-]*$/.test(line.replace(WHO, '')) && /[:_]/.test(line)) next.nobody = true;
        else if (first >= 0 && !summary && !OTHERS.test(free) && !AWAY_WORD.test(line) && !/\d{1,2}[:.]\d{2}/.test(free)) {
          const words = (inName ? line : free.replace(MONTH, ' ')).replace(/20\d{2}|stunden(?:liste|aufzeichnung|zettel)|(?:arbeits)?zeit(?:aufzeichnung|nachweis|erfassung)|monat(?!\p{L})/giu, ' ').replace(/\s+/g, ' ').trim();
          const only = cleaned(words);
          const cells = row.map((c) => withoutDates(c)).filter(Boolean);
          // "Berger | Lena | Personalnr 17"
          const halves = cells.filter((c) => !/\d/.test(c));
          const both = halves.length === 2 && halves.every((c) => !/\s/.test(c)) ? cleaned(halves.join(' ')) : '';
          const heads = cells.length > 1 && cells.some((c) => columnOf(c));
          const guess = (inName ? line : '') || (isName(both) && isWho(both) ? both : '') || cells.map((c) => nameIn(cleaned(c)) || nameIn(c)).find(Boolean) || (isName(only) && isWho(only) ? only : '');
          const title = titleOf(words) || (heads ? '' : (cells.map(titleOf).find(Boolean) ?? ''));
          if (signs) next = { ...next, line };
          else if (guess) next = { ...next, guess, title: '', line };
          else if (title) next = { ...next, title, line };
        }
        above = row;
signs = OTHERS.test(line) && /\s(?:von|durch):?$/i.test(line);
        const together = MONTH_YEAR.exec(line);
        const m = together ?? (who >= 0 || inName ? null : MONTH.exec(line));
        const y = together ? [together[0], together[2]] : /(?<!\d)(20\d{2})(?!\d)/.exec(line.replace(/\d{1,2}\.\s?\d{1,2}\.\s?\d{4}/g, ' '));
        const numeric = /(?<![\d.])(0?[1-9]|1[0-2])[./](20\d{2})(?!\d)/.exec(line);
        const span = /(?:zeitraum|von|vom|monat|abrechnung).*?\d{1,2}\.(\d{1,2})\.(20\d{2}|2\d(?!\d))/i.exec(line);
        if (!month) {
          if (m) context = { month: monthNo(m[1]), year: y ? Number(y[1]) : context.year ?? yearOf(monthNo(m[1]), today) };
          else if (span && !context.month) context = { month: Number(span[1]), year: Number(span[2].padStart(4, '20')) };
          else if (numeric) context = { month: Number(numeric[1]), year: Number(numeric[2]) };
          else if (y && !context.year) context = { ...context, year: Number(y[1]) };
        }
      }
      if (summary) continue;
      const undated = named >= 0 ? !!row[named]?.trim() : !last;
      const prose = row.filter((c) => c.trim()).length === 1 && /(?:\p{L}|:\d{2})[.!?]$/u.test(line.trim()) && line.trim().split(/\s+/).length > 9;
      if (undated && !prose && (times > 1 || (named >= 0 && times))) out.unread.push({ text: line, why: 'Datum nicht erkannt' });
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
    if (UNTIL.test(day?.rest ?? '')) {
      if (!month) context = { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
      continue;
    }
    if (Object.values(next).some(Boolean)) settle(false, date);
    last = date;

    const whoAt = cols ? cols.flatMap((c, i) => (c === 'who' ? [i] : [])).sort((a, b) => Number(/^vor/i.test(headings[b])) - Number(/^vor/i.test(headings[a]))) : [];
    const nobody = whoAt.map((i) => row[i]?.trim() ?? '').find((c) => CELL_ERROR.test(c));
    if (nobody) {
      lastWho = '';
      out.unread.push({ text: line, why: cellError(nobody) });
      continue;
    }
    // the name often only stands in the first of its lines
    lastWho = sender || whoAt.map((i) => row[i]?.trim()).filter(Boolean).join(' ') || lastWho;
    if (!cols) {
      const end = row.slice(Math.max(at, 0)).reverse().find((c) => c.trim())?.trim() ?? '';
      // "7-13 Lena Berger, Service" comes in two cells
      tail = behindTimes(row.slice(Math.max(at, 0)).reverse().find((c) => /\d/.test(c))?.trim() ?? '') || (/\d/.test(end) ? '' : end);
      const text = (cells: string[]) => cells.filter((c) => /^\p{L}[\p{L} .,'’-]+$/u.test(c) && c.replace(WEEKDAY, '')).join(' ');
      // behind the date only when a time follows: "2.11.2026 | Anna | 7:00 | 13:00"
      const time = row.findIndex((c, i) => i > at && /\d/.test(c));
      const here = text(row.slice(0, Math.max(at, 0))) || (at >= 0 && time > at + 1 && !day?.rest.trim() ? text(row.slice(at + 1, time)) : '');
      beside = under?.[1]?.trim() || here || (onlyHere ? '' : beside);
      behind = !under && !!here && !row.slice(0, Math.max(at, 0)).some((c) => c.trim());
      onlyHere = leads || !!under || (!!here && !(at > 0 && row.slice(0, at).some((c) => c.trim())));
    }

    if (cols && columnPeople) {
      for (const who of new Set(columnPeople.filter(Boolean))) {
        const own = cols.map((c, i) => (columnPeople![i] === who ? c : null));
        if (row.some((c, i) => own[i] && AWAY.test(c.trim()))) part.absent.push({ person: who, beside: '', date });
        else take(who, date, line, columnSpans(row, own), true);
      }
      continue;
    }
    if (dayAlone && day && !cols) continue;
    const got = cols ? columnSpans(row, cols) : looseSpans(under?.[2] ? [under[2]] : row.flatMap((c, i) => (i === at ? [day?.rest ?? c] : i < at ? [] : [c])));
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
  const all = filled.flatMap((p) => p.shifts);
  const tails = new Set(all.map((s) => candidate(s.tail)));
  if (tails.size > 1 && !hasLabel && [...tails].some(isName) && all.every((s) => !s.person && !s.beside)) for (const s of all) [s.beside, s.behind] = [candidate(s.tail), true];
  const loose = filled.flatMap((p) => p.shifts.filter((s) => s.beside && titleOf(s.beside)));
  const besides = [...new Set(loose.map((s) => s.beside))];
  const namesBeside = people === true || (people === null && (loose.some((s) => isName(s.beside) && !s.behind) || apart(loose)));
  if (people === null && !namesBeside && besides.length > 1) ask(besides);
  const owner = (x: { person: string; beside: string }) => x.person || (namesBeside && titleOf(x.beside) ? x.beside : '');

  // the person of a part goes on in the next one, until the same days come again
  const daysOf = (p: Part) => new Set(p.shifts.filter((s) => !owner(s)).map((s) => s.date));
  const goOn = (repeated: (p: Part) => void) => {
    const seen = new Map<string, Set<ISODate>>();
    let who = '';
    for (const p of filled) {
      const days = daysOf(p);
      if (p.name || p.nobody) who = p.name;
      else if ([...days].some((d) => seen.get(who)?.has(d))) repeated(p);
      seen.set(who, new Set([...(seen.get(who) ?? []), ...days]));
    }
  };
  // the same days once more below another title: then the titles are the names
  let titles = people === true;
  if (people === null && !hasLabel) goOn((p) => (titles ||= !!p.title));
  if (titles) for (const p of filled) p.name ||= p.title;
  else if (people === null) {
    const open = filled.filter((p) => !p.name && p.title && daysOf(p).size);
    let who = '';
    const owners = new Set(filled.filter((p) => daysOf(p).size).map((p) => (who = p.name || p.title || who)));
    if (open.length && owners.size > 1) ask(open.map((p) => p.title));
  }
  goOn(() => (out.mixed = true));
  filled.reduce((who, p) => (p.nobody ? p.name : (p.name ||= who)), '');
  for (const p of filled) {
    for (const { beside: _, behind: __, tail: ___, ...s } of p.shifts.map((s) => ({ ...s, person: owner(s) || p.name }))) out.shifts.push(s);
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
