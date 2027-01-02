import { readDate } from './read-text';
import { addDays, isoWeekday, weekStart } from './time';
import type { ISODate } from './types';

/** The plan of a week: a column for each day, with times, hours or a cross in it. */
const SHORT = ['mo', 'di', 'mi', 'do', 'fr', 'sa', 'so'];
const LABEL = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const DATE = '\\d{1,2}\\.\\s?\\d{1,2}\\.?(?:\\s?\\d{2,4})?';
const HEADING = new RegExp(`^(?:(mo)(?:ntag)?|(di)(?:enstag)?|(mi)(?:ttwoch)?|(do)(?:nnerstag)?|(fr)(?:eitag)?|(sa)(?:mstag)?|(so)(?:nntag)?)\\.?,?\\s*(?:\\(?${DATE}\\)?)?$`, 'i');
/** 1 = Monday */
const weekday = (heading: string): number => SHORT.indexOf((HEADING.exec(heading.trim())?.slice(1).find(Boolean) ?? '').toLowerCase()) + 1;

const FREE = /^(?:frei|[-–—/]+)?$/i;
const CROSS = /^[x✓✔]$/i;
const LENGTH = /^(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:h|std\.?|stunden?)?$/i;
const RANGE = /(\d{1,2}(?:[:.]\d{2})?)\s*(?:uhr|h)?\s*(?:[-–—]|bis)\s*(\d{1,2}(?:[:.]\d{2})?)(?:\s*(?:uhr|h)(?!\p{L}))?/giu;
/** The cell as the work days of a list say it; null: something else. */
function said(cell: string): string | null {
  const t = cell.trim();
  if (CROSS.test(t)) return '';
  const length = LENGTH.exec(t);
  if (length) return `${length[1]} h`;
  const times = [...t.matchAll(RANGE)].map((m) => `${m[1]}-${m[2]}`);
  return times.length && /^(?:[\s,;/+&]|und|u\.)*$/i.test(t.replace(RANGE, '')) ? times.join(' und ') : null;
}

export const WEEK_HEADING = 'Arbeitstage Mo bis So';
/** Where the columns of the days stand; null when this line does not name at least three days one after the other, each once. */
function weekIn(headers: string[]): { first: number; days: number[] } | null {
  const all = headers.map(weekday);
  const first = all.findIndex(Boolean);
  if (first < 0) return null;
  const end = all.findIndex((d, i) => i > first && !d);
  const days = all.slice(first, end < 0 ? undefined : end);
  const ordered = days.every((d, i) => !i || d > days[i - 1]) && all.filter(Boolean).length === days.length;
  return ordered && days.length > 2 ? { first, days } : null;
}

/** One column instead of one for each day: "Mo-Do 8-12, Fr 8-13". Other tables, such as a roster with letters for its duties, stay as they are. */
export function mergeWeek(headers: string[], rows: string[][]): { headers: string[]; rows: string[][] } {
  const week = weekIn(headers);
  if (!week) return { headers, rows };
  const { first, days } = week;
  const cells = (r: string[]) => days.map((_, i) => r[first + i] ?? '');
  // the dates of the days may stand in a line of their own
  let people = rows.filter((r) => !cells(r).every((c) => new RegExp(`^${DATE}$`).test(c.trim())));
  // next to times "F" is free, but the early duty where others have "S" or "N"
  const letters = people.flatMap(cells).map((c) => c.trim().toUpperCase()).filter((c) => /^\p{L}$/u.test(c));
  if (letters.includes('F') && letters.every((c) => 'FUK'.includes(c))) people = people.map((r) => r.map((c, i) => (i >= first && i < first + days.length && /^f$/i.test(c.trim()) ? '' : c)));
  const filled = people.flatMap(cells).filter((c) => !FREE.test(c.trim()));
  if (!filled.length || filled.filter((c) => said(c) != null).length * 2 <= filled.length) return { headers, rows };
  const joined = (r: string[]) => {
    const own = cells(r);
    const parts = own.map(said);
    const open = own.some((c, i) => !FREE.test(c.trim()) && parts[i] == null) || (parts.includes('') && parts.some(Boolean));
    const groups: Array<{ from: number; to: number; text: string }> = [];
    own.forEach((c, i) => {
      if (FREE.test(c.trim())) return;
      // "u" alone would be read as "und"
      const text = open ? c.trim().replace(/^u$/i, 'Urlaub') : parts[i]!;
      const last = groups.at(-1);
      if (last && last.to === days[i] - 1 && last.text === text) last.to = days[i];
      else groups.push({ from: days[i], to: days[i], text });
    });
    return groups.map((g) => `${LABEL[g.from - 1]}${g.to > g.from ? `-${LABEL[g.to - 1]}` : ''}${g.text && ` ${g.text}`}`).join(', ');
  };
  const put = (r: string[], text: string) => [...Array.from({ length: first }, (_, i) => r[i] ?? ''), text, ...r.slice(first + days.length)];
  return { headers: put(headers, WEEK_HEADING), rows: people.map((r) => put(r, joined(r))) };
}

const near = (today: ISODate) => (a: ISODate, b: ISODate) => Math.abs(Date.parse(a) - Date.parse(today)) - Math.abs(Date.parse(b) - Date.parse(today));
/** The Monday of the week a plan is for, by the dates at its days or "KW 2"; null when it does not say. */
export function weekOf(lines: string[][], today: ISODate): ISODate | null {
  const at = lines.slice(0, 10).findIndex(weekIn);
  if (at < 0) return null;
  const { first, days } = weekIn(lines[at])!;
  const year = Number(today.slice(0, 4));
  const dated = [at, at + 1, at - 1].flatMap((i) => days.map((day, k) => ({ day, text: lines[i]?.[first + k] ?? '' }))).flatMap(({ day, text }) => {
    const m = /(\d{1,2})\.\s?(\d{1,2})\.?(?:\s?(\d{4}|\d{2})(?!\d))?/.exec(text);
    if (!m) return [];
    const fitting = (m[3] ? [m[3]] : [year - 1, year, year + 1]).map((y) => readDate(`${m[1]}.${m[2]}.${y}`, 2000)).filter((d): d is ISODate => !!d && isoWeekday(d) === day && (!!m[3] || Math.abs(Date.parse(d) - Date.parse(today)) < 200 * 86_400_000)).sort(near(today));
    return [fitting[0] ? weekStart(fitting[0]) : null];
  });
  if (dated.length) return dated.every((d) => d === dated[0]) ? dated[0] : null;
  const week = /\b(?:kw|kalenderwoche|woche)\.? ?(\d{1,2})(?![\d.])(?:\s?[/-]?\s?(20\d\d))?/i.exec(lines.slice(0, at + 1).flat().join(' '));
  if (!week || Number(week[1]) < 1 || Number(week[1]) > 53) return null;
  // the 4th of January is always in the first one
  return (week[2] ? [Number(week[2])] : [year - 1, year, year + 1]).map((y) => addDays(weekStart(`${y}-01-04`), 7 * (Number(week[1]) - 1))).sort(near(today))[0];
}
