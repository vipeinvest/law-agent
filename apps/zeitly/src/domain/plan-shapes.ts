import { explains } from './plan-codes';
import { readDate } from './read-text';
import { addDays, isoWeekday, weekStart } from './time';
import type { ISODate } from './types';
import { weekday, weekIn, weekOf } from './week-grid';

/** Plans as people draw them, brought into one shape: a line for each person, a column for each day. */
const RANGE = /\d{1,2}(?:[:.]\d{2})? ?(?:uhr|h)? ?(?:[-–—]|bis) ?\d{1,2}/i;
const DATE = /^(?:\d{4}-\d\d-\d\d|\d{1,2}\.\s?\d{1,2}\.?(?:\s?\d{2,4})?)$/;
/** What may stand on a day of a plan. */
const DUTY = /^(?:\p{L}{1,3}\d{0,2}|frei|urlaub|krank(?:enstand)?|berufsschule|[x✓✔–—/-]+)$/iu;
/** Headings of a timesheet, not of people. */
const NO_PERSON = /^(?:von|bis|beginn|start|anfang|ende?|pausen?|kommen|gehen|stunden|std\.?|dauer|summe|gesamt|soll|ist|saldo|projekt|tätigkeit|kunde|ort|notiz|bemerkung(?:en)?|anmerkung(?:en)?|uhrzeit|zeit(?:en)?|öffnungszeiten)$/i;
const filled = (c: string | undefined): string => c?.trim() ?? '';

const LABEL = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
/** What a heading says about its day. */
interface Head { weekday?: number; day?: number; month?: number; year?: number }
const HEAD = /^(?:(mo|di|mi|do|fr|sa|so)\p{L}*\.?,?\s*)?(?:(\d{1,2})(?:\.\s?(\d{1,2})\.?\s?(\d{4}|\d{2})?|\.)?)?$/iu;
function headOf(cell: string): Head | null {
  const iso = /^(\d{4})-(\d\d)-(\d\d)$/.exec(cell);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const m = cell ? HEAD.exec(cell) : null;
  const [name, day, month] = [m?.[1] ? weekday(cell.replace(/[\s\d.,]+$/, '')) : 0, Number(m?.[2] ?? 0), Number(m?.[3] ?? 0)];
  if (!m || (m[1] && !name) || (!name && !day) || day > 31 || month > 12) return null;
  return { ...(name && { weekday: name }), ...(day && { day }), ...(month && { month }), ...(m[4] && { year: Number(m[4].length === 2 ? `20${m[4]}` : m[4]) }) };
}
const textOf = (h: Head) => [h.weekday && LABEL[h.weekday - 1], h.day && (h.month ? `${h.day}.${h.month}.${h.year ?? ''}` : `${h.day}.`)].filter(Boolean).join(' ');

const KW = /\b(?:kw|kalenderwoche|woche)\.? ?\d{1,2}(?![\d.])/i;
/** "Anna", "Bert" as headings and the days below each other: the other way round. */
function turned(lines: string[][]): string[][] {
  if (lines.slice(0, 10).some((l) => weekIn(l))) return lines;
  for (const k of [0, 1]) {
    const head = (i: number, j = k) => headOf(filled(lines[i]?.[j]));
    const from = lines.slice(0, 12).findIndex((_, i) => head(i) && head(i + 1) && head(i + 2));
    if (from < 1) continue;
    // a line without a day, such as "KW 6", may stand between two weeks
    const at: number[] = [];
    for (let i = from; i < lines.length && i - (at.at(-1) ?? from) < 3; i++) if (head(i)) at.push(i);
    // "KW 5" may stand between the names and its days
    const above = from > 1 && lines[from - 1].filter(filled).length === 1 && KW.test(lines[from - 1].join(' ')) ? from - 2 : from - 1;
    const names = lines[above];
    const numbers = lines.slice(above + 1, at.at(-1)).filter((l, i) => !at.includes(above + 1 + i)).map((l) => KW.exec(l.join(' '))?.[0]).filter(Boolean);
    const both = at.every((i) => head(i, k + 1));
    const days = at.map((i) => ({ r: lines[i], head: { ...head(i), ...(both && head(i, k + 1)) } }));
    // numbers alone may count anything
    if (!days.every((d) => d.head.weekday || d.head.month)) continue;
    const people = names.flatMap((c, j) => (j > k + (both ? 1 : 0) && filled(c) ? [j] : []));
    const cells = people.flatMap((j) => days.map(({ r }) => filled(r[j]))).filter(Boolean);
    if (!people.length || people.some((j) => !/\p{L}{2}/u.test(names[j]) || NO_PERSON.test(filled(names[j]))) || !cells.length || cells.filter((c) => RANGE.test(c) || DUTY.test(c)).length * 2 <= cells.length) continue;
    return [
      ...lines.slice(0, above),
      ...(numbers.length ? [[numbers.join(' ')]] : []),
      ['Name', ...days.map((d) => textOf(d.head))],
      ...people.map((j) => [filled(names[j]), ...days.map(({ r }) => filled(r[j]))]),
      // sums per person say nothing any more
      ...lines.slice(at.at(-1)! + 1).filter((r) => !/^(?:summe|gesamt|stunden|std\.?|soll|ist|saldo)/i.test(filled(r[k]))),
    ];
  }
  return lines;
}

/** Two lines for somebody with split days: the second one has only times. */
function inOneLine(lines: string[][]): string[][] {
  const at = lines.slice(0, 10).findIndex((l) => weekIn(l));
  if (at < 0) return lines;
  const { first, days } = weekIn(lines[at])!;
  const end = first + days.length;
  const out = lines.slice(0, at + 1);
  for (const r of lines.slice(at + 1)) {
    const above = out.length > at + 1 ? out.at(-1)! : null;
    const own = r.slice(first, end).map(filled);
    const second = above?.slice(0, first).some(filled) && !r.slice(0, first).some(filled) && own.some(Boolean) && own.every((c) => !c || (RANGE.test(c) && !/[=:] ?\p{L}|\p{L} ?[=:]/u.test(c)));
    if (second) out[out.length - 1] = above!.map((c, i) => (i >= first && i < end && filled(r[i]) ? (filled(c) ? `${filled(c)} und ${filled(r[i])}` : filled(r[i])) : c));
    else out.push(r);
  }
  return out;
}

export const straighten = (lines: string[][]): string[][] => inOneLine(turned(lines));

const MONTHS = ['jänner', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
/** "Februar 2027", "02/2027" above the plan. */
function monthIn(title: string): { month?: number; year?: number } {
  const name = /(?<!\p{L})(jänner|januar|februar|feber|märz|april|mai|juni|juli|august|september|oktober|november|dezember)(?!\p{L})(?:\D{0,3}(20\d\d))?/iu.exec(title);
  if (name) return { month: MONTHS.indexOf(name[1].toLowerCase().replace('januar', 'jänner').replace('feber', 'februar')) + 1, ...(name[2] && { year: Number(name[2]) }) };
  const both = /(?<![\d.])(0?[1-9]|1[0-2])[/.](20\d\d)(?!\d)/.exec(title);
  return both ? { month: Number(both[1]), year: Number(both[2]) } : {};
}
/** The day of each column of a line of headings, each later than the one before; null when they do not say. */
function datesOf(heads: Head[], title: { month?: number; year?: number }, today: ISODate): ISODate[] | null {
  if (!heads.every((h) => h.day)) return null;
  let month = heads[0].month ?? title.month;
  if (!month) return null;
  const months = heads.map((h, i) => (month = h.month ?? (i && h.day! < heads[i - 1].day! ? (month! % 12) + 1 : month!)));
  const now = Number(today.slice(0, 4));
  const tries = (heads[0].year ?? title.year ? [heads[0].year ?? title.year!] : [now - 1, now, now + 1]).flatMap((first) => {
    let year = first;
    const dates = heads.map((h, i) => readDate(`${h.day}.${months[i]}.${(year += i && months[i] < months[i - 1] ? 1 : 0)}`, 2000));
    return dates.every((d, i): d is ISODate => !!d && (!i || (d > dates[i - 1]! && d <= addDays(dates[i - 1]!, 6))) && (!heads[i].weekday || isoWeekday(d) === heads[i].weekday)) ? [dates as ISODate[]] : [];
  });
  const far = (d: ISODate) => Math.abs(Date.parse(d) - Date.parse(today));
  return tries.sort((a, b) => far(a[0]) - far(b[0]))[0] ?? null;
}

export interface WeekLines { monday: ISODate; /** With all its seven days. */ full: boolean; /** Nothing in the plan says which week it is. */ guessed?: boolean; lines: string[][] }
/** The weeks of a plan for more than one, such as that of a month; empty when there is only one, or nothing to split. */
export function weeksOf(lines: string[][], today: ISODate): WeekLines[] {
  const weeks = wideWeeks(lines, today) ?? stackedWeeks(lines, today);
  return weeks.length > 1 ? weeks : [];
}
/** "Mo Di Mi Mo Di Mi" below "KW 5" and "KW 6". */
function datesByWeek(heads: Head[], above: string[][], today: ISODate, start: ISODate | null = null): ISODate[] | null {
  if (!heads.every((h) => h.weekday && !h.day)) return null;
  const title = above.flat().join(' ');
  const from = /(?<![\d.])(\d{1,2})\. ?(\d{1,2})\.(?: ?(20\d\d))?/.exec(title);
  const day = from && datesOf([{ weekday: heads[0].weekday, day: Number(from[1]), month: Number(from[2]), year: Number(from[3] ?? /(?<!\d)20\d\d(?!\d)/.exec(title)?.[0] ?? 0) || undefined }], {}, today);
  const monday = weekOf([...above.slice(-8), ['', 'Mo', 'Di', 'Mi']], today) ?? (day ? weekStart(day[0]) : start);
  const numbers = [...title.matchAll(new RegExp(KW.source, 'gi'))].map((m) => Number(/\d+$/.exec(m[0])![0]));
  let week = 0;
  const weeks = heads.map((h, i) => (week += i && h.weekday! <= heads[i - 1].weekday! ? 1 : 0));
  // the first one of a year follows the 52nd or 53rd
  if (!monday || (numbers.length > 1 && (numbers.length !== week + 1 || numbers.some((n, i) => i && n !== numbers[i - 1] + 1 && !(n === 1 && numbers[i - 1] > 51))))) return null;
  return heads.map((h, i) => addDays(monday, 7 * weeks[i] + h.weekday! - 1));
}
/** Without a month or a week: the next month whose days fall like this, or from next Monday on. */
function guessDates(heads: Head[], above: string[][], today: ISODate): ISODate[] | null {
  const title = above.flat().join(' ');
  if (!heads.every((h) => h.weekday && !h.month) || monthIn(title).month || KW.test(title) || /\d{1,2}\. ?\d{1,2}\./.test(title)) return null;
  if (!heads.some((h) => h.day)) return heads.some((h, i) => i && h.weekday! <= heads[i - 1].weekday!) ? datesByWeek(heads, [], today, addDays(weekStart(today), 7)) : null;
  const now = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1;
  for (let m = now; m < now + 12; m++) {
    const dates = datesOf(heads, { month: (m % 12) + 1, year: Math.floor(m / 12) }, today);
    if (dates && dates.at(-1)! >= today) return dates;
  }
  return null;
}
/** More than a week of columns. */
function wideWeeks(lines: string[][], today: ISODate): WeekLines[] | null {
  for (let at = 0; at < Math.min(lines.length, 10); at++) {
    const width = lines[at].length;
    const own = lines[at].map((c) => headOf(filled(c)));
    const first = own.findIndex((h, i) => h && own[i + 1] && own[i + 2]);
    if (first < 0) continue;
    let end = first;
    while (end < width && own[end]) end++;
    if (end - first < 6) continue; // two weeks have at least three days each
    // weekdays and dates may stand in two lines
    const other = (lines[at + 1] ?? []).map((c) => headOf(filled(c)));
    const two = own.slice(first, end).every((_, i) => other[first + i]) && !lines[at + 1].slice(0, first).some((c) => /\p{L}{2} \p{L}{2}/u.test(c));
    const heads = own.slice(first, end).map((h, i) => ({ ...h, ...(two && other[first + i]) }));
    if (!heads.some((h) => h.weekday || h.month)) {
      // 1 to 28 below "Februar" are its days
      if (!monthIn(lines.slice(0, at).flat().join(' ')).month) continue;
    }
    const said = datesOf(heads, monthIn(lines.slice(0, at).flat().join(' ')), today) ?? datesByWeek(heads, lines.slice(0, at), today);
    const dates = said ?? guessDates(heads, lines.slice(0, at), today);
    if (!dates) continue;
    const mondays = [...new Set(dates.map(weekStart))];
    const names = lines[at].slice(0, first).map((c, i) => filled(c) || (two ? filled(lines[at + 1][i]) : ''));
    return mondays.map((monday) => {
      const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
      const columns = week.map((d) => dates.indexOf(d));
      return {
        monday,
        full: columns.every((c) => c >= 0),
        ...(!said && { guessed: true }),
        lines: [
          ...lines.slice(0, at),
          [...names, ...week.map((d, i) => `${LABEL[i]} ${Number(d.slice(8))}.${Number(d.slice(5, 7))}.${d.slice(0, 4)}`)],
          ...lines.slice(at + (two ? 2 : 1)).map((r) => {
            if (explains(r)) return [r.map(filled).filter(Boolean).join(' | ')];
            const beside = r.slice(end);
            return [...Array.from({ length: first }, (_, i) => r[i] ?? ''), ...columns.map((c) => (c < 0 ? '' : (r[first + c] ?? ''))), ...(explains(beside) ? beside : [])];
          }),
        ],
      };
    });
  }
  return null;
}
/** The same people again below, for the next week. */
function stackedWeeks(lines: string[][], today: ISODate): WeekLines[] {
  const heads = lines.flatMap((l, i) => (weekIn(l) ? [i] : []));
  if (heads.length < 2) return [];
  const isTitle = (r: string[] | undefined) => !!r && /\b(?:kw|kalenderwoche|woche)\b/i.test(r.join(' ')) && r.filter(filled).length < 3;
  // "KW 6" stands above the headings of its week
  const starts = heads.map((h, i) => (i ? [h - 1, h - 2].find((k) => k > heads[i - 1] && isTitle(lines[k]) && (k === h - 1 || !lines[h - 1].some(filled))) ?? h : 0));
  const blocks = starts.map((from, i) => lines.slice(from, starts[i + 1] ?? lines.length));
  const mondays = blocks.map((b) => weekOf(b, today));
  if (mondays.some((m) => !m) || new Set(mondays).size < mondays.length) return [];
  const legend = lines.filter((r) => explains(r));
  return blocks.map((b, i) => ({ monday: mondays[i]!, full: true, lines: [...b.filter((r) => !explains(r)), ...legend] }));
}
