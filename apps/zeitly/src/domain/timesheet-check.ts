/**
 * Checks a timesheet somebody already has, as text copied from a spreadsheet, against the limits of AZG and ARG.
 * Runs in the browser of the visitor: nothing of the list is sent anywhere.
 */
import { evaluatePeriod } from './rules';
import { parseCsv, parseDate, parseEndTime, parseTime } from './read-text';
import { addDays, isoDateFromYMD, localDateTimeToInstant, minutesBetween } from './time';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type ISODate, type TimeEntry, type Violation, type ViolationCode } from './types';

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
  unread: UnreadLine[];
  /** The lines only have the number of the day, and no heading says which month it is. */
  needsMonth: boolean;
}

export const MAX_LINES = 20_000;

const MONTH = /(?<!\p{L})(j[äa]nner|januar|feb(?:er|ruar)|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember|(?:jän|jan|feb|mär|mrz|apr|jun|jul|aug|sept?|okt|nov|dez)(?=\.?\s*\d))(?!\p{L})/iu;
/** After the number of a day also short: "2. Nov". */
const MONTH_WORD = /^(?:j[äa]n|feb|m[äa]e?r|mrz|apr|mai|jun|jul|aug|sep|okt|nov|dez)/i;
const MONTH_STARTS = ['j', 'f', 'm', 'ap', 'mai', 'jun', 'jul', 'au', 's', 'o', 'n', 'd'];
const monthNo = (name: string) => ((n) => (/^j[aä]n/.test(n) ? 1 : /^m(ä|ae|a)?rz?/.test(n) ? 3 : MONTH_STARTS.findIndex((x, i) => i !== 0 && i !== 2 && n.startsWith(x)) + 1))(name.toLowerCase());
const WEEKDAY = /^(?:(?:mo|di|mi|do|fr|sa|so)(?:\.|(?=[\s,]|$))|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|sonnabend)[\s,.]*/i;
const SUM = /^(?:summe|gesamt|total|übertrag|saldo|soll|ist|woche|kw)(?!\p{L})/iu;
const WHO = /^(?:mitarbeiter(?:[:*/]?in)?|(?:dienst|arbeit)nehmer(?:[:*/]?in)?|(?:vor- und )?(?:nach|zu)?name|person)(?!\p{L})\s*:?\s*/iu;

type Column = 'date' | 'who' | 'from' | 'to' | 'break' | 'breakFrom' | 'breakTo' | 'total';
function columnOf(heading: string): Column | null {
  const h = heading.toLowerCase().replace(/\s+/g, ' ').trim();
  const from = /(^|[^\p{L}])(von|start|kommen|kommt|anfang|ein)($|[^\p{L}])|beginn|^ab$/u.test(h);
  const to = /(^|[^\p{L}])(bis|ende|gehen|geht|stopp?|aus)($|[^\p{L}])|(dienst|arbeits|pausen)ende/u.test(h);
  if (/pause|unterbrechung/.test(h)) return from && to ? 'break' : from ? 'breakFrom' : to ? 'breakTo' : 'break';
  if (from && to) return null;
  if (from) return 'from';
  if (to) return 'to';
  if (/^(datum|date|tag|tag\/datum|datum\/tag)$/.test(h)) return 'date';
  if (/^(mitarbeiter|dienstnehmer|arbeitnehmer|(nach|zu)?name|person)/.test(h)) return 'who';
  if (/stunden|std|dauer|summe|gesamt|netto|arbeitszeit|^ist/.test(h) && !/soll|über|mehr|saldo|plus|minus|konto|nacht|sonn|feier/.test(h)) return 'total';
  return null;
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const gross = (start: string, end: string) => ((n) => (n <= 0 ? n + 1440 : n))(minutes(end) - minutes(start));

/** "7", "7h" or "7,5" in a column of clock times. */
function clock(text: string, after: string | null = null): string | null {
  const s = text.replace(/\s*(uhr|h)\.?$/i, '').trim();
  const known = after ? parseEndTime(s, after) : parseTime(s);
  if (known) return known;
  const n = /^\d{1,2}(?:[.,]\d+)?$/.test(s) ? Number(s.replace(',', '.')) : NaN;
  return n >= 0 && n <= 24 ? `${String(Math.floor(n) % 24).padStart(2, '0')}:${String(Math.round((n % 1) * 60)).padStart(2, '0')}` : null;
}

/** A length: 0:30, 30, "30 min", 0,5, "½ h", or from–to. Up to four are hours, more are minutes. */
function pauseLength(text: string): number | null {
  const s = text.replace(/½/g, '0,5').replace(/^pause:?\s*/i, '').trim();
  const span = /^(\d{1,2}[:.]\d{2})\s*(?:-|–|bis)\s*(\d{1,2}[:.]\d{2})/.exec(s);
  if (span) return gross(clock(span[1])!, clock(span[2])!);
  const dotted = /^([0-3])\.(00|15|30|45)(?!\d)/.exec(s);
  if (dotted) return Number(dotted[1]) * 60 + Number(dotted[2]);
  const hm = /^(\d):(\d{2})(?!\d)|^0(\d):(\d{2})(?!\d)/.exec(s);
  if (hm) return Number(hm[1] ?? hm[3]) * 60 + Number(hm[2] ?? hm[4]);
  const n = /^(\d+(?:[.,]\d+)?)\s*(min|m|'|h|std)?/i.exec(s);
  if (!n) return null;
  const v = Number(n[1].replace(',', '.'));
  const m = /^(h|std)/i.test(n[2] ?? '') || (!n[2] && v <= 4) ? v * 60 : v;
  return m <= 240 ? Math.round(m) : null;
}

/** Hours of the day as 8:30 or 8,5. */
function hours(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?!\d)/.exec(text);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const n = /^(\d{1,2}(?:[.,]\d+)?)\s*(?:h|std\.?)?$/i.exec(text);
  return n ? Math.round(Number(n[1].replace(',', '.')) * 60) : null;
}

/** What a sum of the day tells about the break, when nothing else does. */
const breakFromTotal = (whole: number, total: number | null) => (total !== null && total <= whole && whole - total <= 180 ? whole - total : null);

type Spans = { spans: Array<[string, string]>; pause: number | null } | { why: string };

/** Lines without headings: times in pairs, then a break, then perhaps the sum. */
function looseSpans(line: string): Spans {
  let rest = line;
  let pause: number | null = null;
  rest = rest.replace(/(?:pause|p\.)\s*:?\s*(\d{1,2}[:.]\d{2}\s*(?:-|–|bis)\s*\d{1,2}[:.]\d{2}|\d+(?:[.,:]\d+)?\s*(?:min|h|std)?)|(\d+)\s*min(?:uten)?\.?(?:\s*pause)?/gi, (_, a, b) => {
    pause = (pause ?? 0) + (pauseLength(a ?? `${b} min`) ?? 0);
    return ' ';
  });
  const spans: Array<[string, string]> = [];
  rest = rest.replace(/(?<![\d.,:])(\d{1,2}(?:[:.]\d{2})?)\s*(?:h|uhr)?\s*(?:-|–|—|bis)\s*(\d{1,2}(?:[:.]\d{2})?)(?![\d:]|[.,]\d)/gi, (all, a, b) => {
    const start = clock(a);
    const end = start && clock(b, start);
    if (!start || !end) return all;
    spans.push([start, end]);
    return ' ';
  });
  const left = (rest.match(/(?<![\d.,:])\d{1,2}[:.]\d{2}(?![\d:]|[.,]\d)/g) ?? []).map((x) => clock(x)).filter((x): x is string => !!x);
  if (!spans.length) {
    if (left.length < 2) return { why: left.length ? 'Beginn oder Ende fehlt' : 'keine Uhrzeiten' };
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
  if (pause === null) {
    const whole = spans.reduce((n, [a, b]) => n + gross(a, b), 0);
    const numbers = rest.split(/\s+/).filter((x) => /^\d{1,3}(?:,\d+)?$/.test(x));
    const lengths = [...left.map(minutes), ...numbers.map((x) => ((n) => (n <= 16 ? n * 60 : n))(Number(x.replace(',', '.'))))];
    pause = lengths.find((n) => n > 0 && n <= 120 && n < whole) ?? lengths.map((n) => breakFromTotal(whole, n)).find((n) => n !== null) ?? null;
  }
  return { spans, pause };
}

function columnSpans(row: string[], cols: Array<Column | null>): Spans {
  const spans: Array<[string, string]> = [];
  let start: string | null = null;
  let pauseStart: string | null = null;
  let pause: number | null = null;
  let total: number | null = null;
  let half = false;
  cols.forEach((c, i) => {
    const text = (row[i] ?? '').trim();
    if (!c || !text || /^[-–—]+$/.test(text)) return;
    if (c === 'from') {
      half ||= !!start;
      start = clock(text);
    } else if (c === 'to') {
      const end = clock(text, start);
      if (start && end) spans.push([start, end]);
      else if (end) half = true;
      if (end) start = null;
    } else if (c === 'break') pause = pauseLength(text) ?? pause;
    else if (c === 'breakFrom') pauseStart = clock(text);
    else if (c === 'breakTo') {
      const end = clock(text);
      if (pauseStart && end) pause = (pause ?? 0) + gross(pauseStart, end);
    } else if (c === 'total') total ??= hours(text);
  });
  if (half || start) return { why: 'Beginn oder Ende fehlt' };
  if (!spans.length) return { why: total ? 'nur Stunden, keine Uhrzeiten' : 'keine Uhrzeiten' };
  return { spans, pause: pause ?? breakFromTotal(spans.reduce((n, [a, b]) => n + gross(a, b), 0), total) };
}

/** `month` ("2026-11") helps where the lines only have the number of the day; `today` gives dates without a year theirs. */
export function readTimesheet(text: string, today: ISODate, month: string | null = null): ReadSheet {
  const rows = parseCsv(text).slice(0, MAX_LINES);
  const out: ReadSheet = { shifts: [], unread: [], needsMonth: false };
  let cols: Array<Column | null> | null = null;
  let headings: string[] = [];
  let context: { year: number | null; month: number | null } = month ? { year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)) } : { year: null, month: null };
  let person = '';
  let last: ISODate | null = null;

  const real = (y: number, m: number, d: number) => parseDate(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  /** The day at the beginning of a text, and what follows it. */
  const dayIn = (cell: string, only: boolean): { date: ISODate | null; rest: string; bare?: boolean } | null => {
    const s = cell.trim().replace(WEEKDAY, '');
    const full = /^(\d{4}-\d{2}-\d{2}|\d{1,2}\.\s?\d{1,2}\.\s?(?:\d{4}|\d{2})(?![\d:.])|\d{1,2}\/\d{1,2}\/\d{4})/.exec(s);
    if (full) return { date: parseDate(full[1].replace(/\s/g, '')), rest: s.slice(full[1].length) };
    const short = /^(\d{1,2})\.\s?(\d{1,2})\.(?!\d)/.exec(s) ?? (only ? /^(\d{1,2})\.(\d{1,2})$/.exec(s) : null);
    if (short) {
      const [d, m] = [Number(short[1]), Number(short[2])];
      const year = context.year ?? Number(today.slice(0, 4));
      const date = m >= 1 && m <= 12 ? real(year, m, d) : null;
      return { date: date && context.year === null && date > addDays(today, 31) ? real(year - 1, m, d) : date, rest: s.slice(short[0].length) };
    }
    const named = /^(\d{1,2})\.?\s+(\p{L}{3,})\.?/u.exec(s);
    if (named && MONTH_WORD.test(named[2])) return { date: real(context.year ?? Number(today.slice(0, 4)), monthNo(named[2]), Number(named[1])), rest: s.slice(named[0].length) };
    const bare = only ? /^(\d{1,2})\.?(?:\s+(?:mo|di|mi|do|fr|sa|so)\.?)?$/i.exec(s) : null;
    if (!bare || Number(bare[1]) < 1 || Number(bare[1]) > 31) return null;
    return { date: context.month && context.year ? real(context.year, context.month, Number(bare[1])) : null, rest: '', bare: true };
  };

  for (const row of rows) {
    const line = row.filter(Boolean).join(' ').replace(/\s+/g, ' ');
    const found = row.map(columnOf);
    if (found.includes('from') && found.includes('to') && !/\d{1,2}[:.]\d{2}/.test(line)) {
      cols = found;
      headings = row;
      continue;
    }
    const first = row.findIndex((c) => c.replace(WEEKDAY, ''));
    const named = cols ? Math.max(cols.findIndex((c, i) => c === 'date' && /dat/i.test(headings[i])), cols.indexOf('date')) : -1;
    // the bare number of a day stands at the beginning of its line, any other date may stand further on
    const at = named >= 0 ? named : row.findIndex((c, i) => ((d) => !!d && (!d.bare || i === first))(dayIn(c, row.length > 1)));
    const day = at >= 0 && !SUM.test(row[0]) ? dayIn(row[at] ?? '', row.length > 1) : null;
    const others = row.map((c, i) => (i === at ? (day?.rest ?? c) : c)).filter(Boolean).join(' ');
    const times = others.match(/\d{1,2}[:.]\d{2}(?!\d)/g)?.length ?? 0;

    if (!day) {
      // a title: whose list it is, and of which month
      const who = row.findIndex((c) => WHO.test(c));
      if (who >= 0 && times < 2) person = row[who].replace(WHO, '') || row.slice(who + 1).find((c) => c && /\p{L}{2}/u.test(c)) || person;
      const m = MONTH.exec(line);
      const y = /(?<!\d)(20\d{2})(?!\d)/.exec(line);
      const numeric = /(?<![\d.])(0?[1-9]|1[0-2])[./](20\d{2})(?!\d)/.exec(line);
      const span = /(?:zeitraum|von|vom|monat|abrechnung).*?\d{1,2}\.(\d{1,2})\.(20\d{2})/i.exec(line);
      if (times < 2 && !month) {
        if (m) context = { month: monthNo(m[1]), year: y ? Number(y[1]) : context.year ?? yearOf(monthNo(m[1]), today) };
        else if (span && !context.month) context = { month: Number(span[1]), year: Number(span[2]) };
        else if (numeric) context = { month: Number(numeric[1]), year: Number(numeric[2]) };
        else if (y && !context.year) context = { ...context, year: Number(y[1]) };
      }
      // a second line for the same day has no date of its own
      if (times < 2 || !last || SUM.test(line) || (at >= 0 && row[at])) continue;
    }
    const date: ISODate | null = day ? day.date : last;
    if (!date) {
      if (day?.bare && !context.month) out.needsMonth ||= times > 0 || !!cols;
      else if (times) out.unread.push({ text: line, why: 'Datum nicht erkannt' });
      continue;
    }
    // "1.11.2026 - 30.11.2026" above the table
    if (/^\s*(?:-|–|bis)\s*\d{1,2}\.\d{1,2}\./.test(day?.rest ?? '')) {
      context = { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
      continue;
    }
    last = date;
    const got: Spans = cols ? columnSpans(row, cols) : looseSpans(others);
    if ('why' in got) {
      // in a table an empty day is a free one
      if (!(cols && got.why === 'keine Uhrzeiten') && !/urlaub|krank|feiertag|zeitausgleich|frei/i.test(others) && hasLength(others)) out.unread.push({ text: line, why: got.why });
      continue;
    }
    const whoAt = cols ? cols.indexOf('who') : -1;
    const name = (whoAt >= 0 && row[whoAt]) || person;
    const whole = got.spans.reduce((n, [a, b]) => n + gross(a, b), 0);
    if (got.pause !== null && got.pause >= whole) {
      out.unread.push({ text: line, why: 'Pause so lang wie die Arbeitszeit' });
      continue;
    }
    // a break belongs to the longest part of the day
    const longest = got.spans.reduce((best, s, i) => (gross(...s) > gross(...got.spans[best]) ? i : best), 0);
    got.spans.forEach(([start, end], i) => out.shifts.push({ person: name, date, start, end, breakMinutes: i === longest ? got.pause && Math.min(got.pause, gross(start, end) - 1) : got.pause === null ? null : 0 }));
  }
  return out;
}

/** Zeros stand for a day without work. */
const hasLength = (s: string) => (s.match(/\d+/g) ?? []).some((n) => Number(n) > 0);
/** "November" without a year: the last one that has begun. */
const yearOf = (month: number, today: ISODate) => Number(today.slice(0, 4)) - (isoDateFromYMD(Number(today.slice(0, 4)), month, 1) > today ? 1 : 0);

export interface CheckFinding {
  code: ViolationCode;
  /** false: allowed under conditions, only worth a look. */
  breach: boolean;
  text: string;
}
export interface CheckedDay {
  date: ISODate;
  shifts: ListedShift[];
  workedMinutes: number;
  pauseMinutes: number;
  findings: CheckFinding[];
}
export interface CheckedPerson {
  name: string;
  days: CheckedDay[];
  workedMinutes: number;
}

const hm = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
const R = DEFAULT_RULES;
const TEXTS: Partial<Record<ViolationCode, (v: Violation) => string>> = {
  DAILY_MAX_EXCEEDED: (v) => `${hm(R.maxDailyMinutes + v.minutes!)} Stunden gearbeitet, erlaubt sind höchstens 12`,
  BREAK_MISSING: (v) => `${R.minBreakMinutes - v.minutes!} Minuten Pause, nötig sind 30`,
  REST_TOO_SHORT: (v) => `Nur ${hm(R.minDailyRestMinutes - v.minutes!)} Stunden Ruhe seit dem letzten Dienst, nötig sind 11`,
  WEEKLY_MAX_EXCEEDED: (v) => `${hm(R.maxWeeklyMinutes + v.minutes!)} Stunden in dieser Woche, erlaubt sind höchstens 60`,
  AVG_17W_EXCEEDED: () => 'Mehr als 48 Stunden pro Woche im Schnitt der letzten 17 Wochen',
  WEEKEND_REST_SHORT: () => 'Keine 36 Stunden Ruhe am Stück am Wochenende',
  ENTRY_OVERLAP: () => 'Zwei Zeilen überschneiden sich',
  SUNDAY_WORK: () => 'Arbeit am Sonntag ist nur mit einer Ausnahme erlaubt, etwa im Gastgewerbe',
  HOLIDAY_WORK: () => 'Arbeit am Feiertag wird zusätzlich bezahlt',
};

/** `weekendWork`: people regularly work on weekends and have their free days during the week. */
export function checkTimesheet(shifts: ListedShift[], weekendWork: boolean): CheckedPerson[] {
  const people = new Map<string, ListedShift[]>();
  for (const s of shifts) {
    const own = people.get(s.person);
    if (own) own.push(s);
    else people.set(s.person, [s]);
  }
  return [...people].map(([name, own]) => {
    const entries: TimeEntry[] = own.map((s, i) => {
      const startAt = localDateTimeToInstant(s.date, s.start, R.timeZone);
      const same = localDateTimeToInstant(s.date, s.end, R.timeZone);
      return { id: String(i), userId: 'x', date: s.date, startAt, endAt: same > startAt ? same : localDateTimeToInstant(addDays(s.date, 1), s.end, R.timeZone), breakMinutes: s.breakMinutes ?? 0, durationMinutes: null, type: 'work', location: 'office', projectId: null, note: null, source: 'import', status: 'approved' };
    });
    const days = new Map<ISODate, CheckedDay>();
    own.forEach((s, i) => {
      const d = days.get(s.date) ?? { date: s.date, shifts: [], workedMinutes: 0, pauseMinutes: 0, findings: [] };
      d.shifts.push(s);
      d.pauseMinutes += s.breakMinutes ?? 0;
      d.workedMinutes += minutesBetween(entries[i].startAt!, entries[i].endAt!) - (s.breakMinutes ?? 0);
      days.set(s.date, d);
    });
    const dates = [...days.keys()].sort();
    const seen = new Set<string>();
    for (const month of new Set(dates.map((d) => d.slice(0, 7)))) {
      const [year, m] = month.split('-').map(Number);
      const result = evaluatePeriod({ userId: 'x', year, month: m, rules: { ...R, weekendWork }, employment: DEFAULT_EMPLOYMENT, entries, absences: [], balanceStartMinutes: 0 });
      for (const v of [...result.days, ...result.weeks].flatMap((d) => d.violations)) {
        const text = v.code === 'WEEKEND_REST_SHORT' && weekendWork ? 'In dieser Woche fehlen 36 Stunden Ruhe am Stück mit einem ganzen freien Tag' : TEXTS[v.code]?.(v);
        if (!text || seen.has(`${v.code} ${v.date}`)) continue;
        seen.add(`${v.code} ${v.date}`);
        // a finding about the week stands at its last day of work
        const day = days.get(v.date) ?? days.get(dates.filter((d) => d <= v.date).pop() ?? dates[0])!;
        const unknown = v.code === 'BREAK_MISSING' && day.shifts.every((s) => s.breakMinutes === null);
        day.findings.push({ code: v.code, breach: v.severity !== 'info', text: unknown ? 'Keine Pause eingetragen, nötig sind 30 Minuten' : text });
      }
    }
    const list = dates.map((d) => days.get(d)!);
    for (const d of list) d.shifts.sort((a, b) => a.start.localeCompare(b.start));
    return { name, days: list, workedMinutes: list.reduce((n, d) => n + d.workedMinutes, 0) };
  });
}
