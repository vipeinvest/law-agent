import { readDate } from './read-text';
import { addDays, isoWeekday, weekStart } from './time';
import type { ISODate } from './types';

/** The plan of a week: a column for each day, with times, hours or a cross in it. */
const SHORT = ['mo', 'di', 'mi', 'do', 'fr', 'sa', 'so'];
const LABEL = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const DATE = '(?:\\d{4}-\\d\\d-\\d\\d|\\d{1,2}\\.\\s?\\d{1,2}\\.?(?:\\s?\\d{2,4})?)';
const HEADING = new RegExp(`^(?:(mo)(?:ntag)?|(di)(?:enstag)?|(mi)(?:ttwoch)?|(do)(?:nnerstag)?|(fr)(?:eitag)?|(sa)(?:mstag)?|(so)(?:nntag)?)\\.?,?\\s*(?:\\(?${DATE}\\)?)?$`, 'i');
const tidy = (c: string) => c.trim().replace(/\s+/g, ' ');
/** 1 = Monday. Excel gives a date cell as 2027-01-18. */
export const weekday = (heading: string): number => {
  const h = heading.trim();
  const date = /^\d{4}-\d\d-\d\d$/.test(h) && readDate(h, 2000);
  return date ? isoWeekday(date) : SHORT.indexOf((HEADING.exec(h)?.slice(1).find(Boolean) ?? '').toLowerCase()) + 1;
};

const FREE = /^(?:frei|[-–—/]+|0(?:[.,:]0+)?(?: ?h)?)?$/i;
const CROSS = /^[x✓✔]$/i;
/** Letters most plans have for a day away, and the word for it. */
const AWAY: Array<[RegExp, string]> = [[/^(?:u|ur|url|ul)\.?$/i, 'Urlaub'], [/^(?:k|kr|krk|ks)\.?$/i, 'krank'], [/^ft$/i, 'Feiertag'], [/^(?:rt|ruhetag|geschlossen|zu|sperrtag|betriebsruhe)$/i, 'frei']];
const inWords = (c: string) => AWAY.find(([fits]) => fits.test(c))?.[1] ?? c;
const SCHOOL = /^(?:berufsschule|schule|bs)$/i;
const NUMBER = /^\d{1,2}(?:[.,]\d{1,2})?$/;
const LENGTH = /^(\d{1,2}(?:[.,]\d{1,2})?) ?(?:h|std\.?|stunden?)?$/i;
const RANGE = /(\d{1,2}(?:[:.]\d{2})?) ?(?:uhr|h)? ?(?:[-–—]|bis) ?(\d{1,2}(?:[:.]\d{2})?)(?: ?(?:uhr|h)(?!\p{L}))?/giu;
/** "0800-1600" */
const FOUR_DIGITS = /(?<!\d)([01]\d|2[0-4])([0-5]\d) ?[-–—] ?([01]\d|2[0-4])([0-5]\d)(?!\d)/g;
/** Three shifts as the face of a clock shows them. */
const ON_THE_CLOCK: Record<string, string> = { '6-2': '6-14', '2-10': '14-22', '10-6': '22-6' };
const rangesIn = (t: string) => [...t.matchAll(RANGE)].map((m) => `${m[1]}-${m[2]}`);
/** The cell as the work days of a list say it; null: something else. */
function said(t: string): string | null {
  if (CROSS.test(t)) return '';
  const length = LENGTH.exec(t);
  if (length) return `${length[1]} h`;
  const times = rangesIn(t);
  return times.length && /^(?:[\s,;/+&]|und|u\.)*$/i.test(t.replace(RANGE, '')) ? times.join(' und ') : null;
}

/** Away, unsure, or something that is no work at a place: whole words, beginnings and ends of words. */
const NO_WORK = new RegExp(
  `(?<!\\p{L})(?:${[
    '(?:url|urlaub|krank|arzt|kein|entf[aä]ll|ruf|physio|pflege(?:frei|url|karenz))\\p{L}*',
    '\\p{L}*(?:urlaub|ur?laubs?tag|frei|arzt|ärztin|kurs|schulung|bildung|seminar|bereitschaft|pause|karenz|ausgleich|therapie)',
    'za|feiertag|bs|abw|abwesend|nicht|nur|ohne|außer|statt|oder|ev|evtl?|event|eventuell|vielleicht|möglich|wunsch|bedarf|falls|abruf|stand-?by|kann|könnte|verfügbar|gesperrt|geschlossen|papamonat|termin|amt|behörde|privat|ca|uhr|h|std',
  ].join('|')})(?!\\p{L})|^\\p{L}*schule$|(?<!\\p{L})(?:ab|bis)$`,
  'iu',
);
/** "Etage 1-2" counts floors; rooms are cleaned from eight to two as well, but not from one to twelve. */
const COUNTED = /^(?:etage|stock|stockwerk|tisch|klasse|reihe|seite|parzelle|top)n?$/i;
const fromNight = (t: string) => ((m) => !!m && Number(m[1]) < 5 && (Number(m[1]) < 3 || Number(m[2]) - Number(m[1]) < 4) && Number(m[2]) > Number(m[1]))(/^(\d{1,2})-(\d{1,2})$/.exec(t));
/** "Traktor 6-19" or "6-14:30 Presse": the times, and what is done then; null for anything else. */
export function timesAndWork(cell: string): { times: string; work: string } | null {
  const times = [...cell.matchAll(RANGE)];
  if (!times.length || said(cell) !== null) return null;
  const last = times.at(-1)!;
  const [front, span, behind] = [cell.slice(0, times[0].index).replace(/ von:? *$/i, ''), cell.slice(times[0].index, last.index + last[0].length), cell.slice(last.index + last[0].length)].map((t) => t.replace(/^[\s:,.(–-]+|[\s:,)(–-]+$/g, ''));
  const work = front || behind;
  if ((front && behind) || !/^\p{L}[\p{L}\d ./&+-]{1,39}$/u.test(work) || NO_WORK.test(work) || COUNTED.test(work)) return null;
  const at = said(span);
  return at === null || fromNight(at) ? null : { times: at, work };
}

export const WEEK_HEADING = 'Arbeitstage Mo bis So';
/** Where the columns of the days stand; null when this line does not name at least three days one after the other, each once. */
export function weekIn(headers: string[]): { first: number; days: number[] } | null {
  const all = headers.map(weekday);
  const first = all.findIndex(Boolean);
  if (first < 0) return null;
  const end = all.findIndex((d, i) => i > first && !d);
  const days = all.slice(first, end < 0 ? undefined : end);
  const ordered = days.every((d, i) => !i || d > days[i - 1]) && all.filter(Boolean).length === days.length;
  return ordered && days.length > 2 ? { first, days } : null;
}

/** A line with the dates of the days, one day after the other: "8.5" three times is a length. */
function datesBelow(cells: string[], days: number[]): boolean {
  const dates = cells.map((c) => (new RegExp(`^${DATE}$`).test(c.trim()) ? (/^\d{4}-/.test(c.trim()) ? c.trim().slice(5).split('-').reverse() : c.split('.')).slice(0, 2).map(Number) : null));
  // a day after the other, over the end of a month as well
  return dates.every((d, i) => d && (!i || !dates[i - 1] || d[0] - dates[i - 1]![0] === days[i] - days[i - 1] || (d[0] < 7 && dates[i - 1]![0] > 21)));
}
/** More headings above or below the line of the days belong to a table of their own, unless the dates stand there too. */
export const ownTable = (headers: string[], row: string[]): boolean => {
  const week = weekIn(headers);
  return !!week && !weekIn(row) && !datesBelow(week.days.map((_, i) => row[week.first + i] ?? ''), week.days);
};

const FROM = /^(?:von|ab|beginn|start|anfang|kommen|kommt)$/i;
const TO = /^(?:bis|ende?|gehen|geht)$/i;
/** A plan with "von" and "bis" in columns of their own: one column for each day instead. Columns such as the break of a day go. */
export function joinPairs(lines: string[][]): string[][] {
  for (let at = 0; at < Math.min(lines.length, 10); at++) {
    // "Mo von", "Mo bis" in one heading, or the words in one of the next lines
    const inOne = lines[at].map((c) => /^(.*\S)\s+(\S+)$/.exec(c.trim())).map((m) => (m && weekday(m[1]) && (FROM.test(m[2]) || TO.test(m[2])) ? { day: m[1], word: m[2] } : null));
    const below = inOne.some(Boolean) ? at : [at + 1, at + 2].find((i) => lines[i]?.filter((c) => FROM.test(c.trim())).length > 2);
    if (below == null) continue;
    const heads = lines[at].map((c, i) => inOne[i]?.day ?? c.trim());
    const words = below === at ? heads.map((_, i) => inOne[i]?.word ?? '') : lines[below].map((c) => c.trim());
    // a day begins where its name stands, and a merged cell repeats it
    const starts = heads.flatMap((h, i) => (weekday(h) && weekday(h) !== weekday(heads[i - 1] ?? '') ? [i] : []));
    if (starts.length < 3) continue;
    const width = Math.max(...words.flatMap((w, i) => (TO.test(w) ? [i] : []))) - starts.at(-1)!;
    const size = starts[1] - starts[0];
    if (!starts.every((s, i) => !i || s - starts[i - 1] === size) || width < 1 || width >= size) continue;
    const end = starts.at(-1)! + size;
    const offsets = Array.from({ length: size }, (_, k) => k).filter((k) => FROM.test(words[starts[0] + k] ?? '') && TO.test(words[starts[0] + k + 1] ?? ''));
    if (!offsets.length) continue;
    const merge = (r: string[], cell: (start: number) => string) => [...Array.from({ length: starts[0] }, (_, i) => r[i] ?? ''), ...starts.map(cell), ...r.slice(end)];
    const time = (r: string[]) => (start: number) =>
      offsets
        .map((k) => [r[start + k]?.trim() ?? '', r[start + k + 1]?.trim() ?? ''])
        .filter(([a, b]) => a || b)
        .map(([a, b]) => (a !== b && (/^\d/.test(a) || /^\d/.test(b)) ? `${a || '?'}-${b || '?'}` : a || b))
        .join(' und ');
    return lines.flatMap((r, i) => (i < at ? [r] : i === at ? [merge(heads, (s) => heads[s])] : i < below ? [merge(r, (s) => r[s] ?? '')] : i === below ? [] : [merge(r, time(r))]));
  }
  return lines;
}

/** So that the days of a week stay a text of a list: a remark may be as long as it likes. */
const short = (t: string) => (t.length > 50 ? `${t.slice(0, 49)}…` : t);
const spans = (days: number[]) => {
  const out: Array<{ from: number; to: number }> = [];
  for (const d of days) {
    const last = out.at(-1);
    if (last?.to === d - 1) last.to = d;
    else out.push({ from: d, to: d });
  }
  return out.map((g) => `${LABEL[g.from - 1]}${g.to > g.from ? `-${LABEL[g.to - 1]}` : ''}`);
};

/** One column instead of one for each day: "Mo-Do 8-12, Fr 8-13". Other tables, such as a roster with letters for its duties, stay as they are. */
export function mergeWeek(headers: string[], rows: string[][]): { headers: string[]; rows: string[][] } {
  const week = weekIn(headers);
  if (!week) return { headers, rows };
  const { first, days } = week;
  const inWeek = (i: number) => i >= first && i < first + days.length;
  const raw = (r: string[]) => days.map((_, i) => r[first + i] ?? '');
  // the dates of the days may stand in a line of their own, or next to the other headings
  const dates = rows.find((r) => datesBelow(raw(r), days));
  const names = Array.from({ length: Math.max(headers.length, dates?.length ?? 0) }, (_, i) => headers[i]?.trim() || (inWeek(i) ? '' : (dates?.[i] ?? '')));
  // the days once more above the next department: only its name is left
  const again = (r: string[]) => !!weekIn(r) && weekIn(r)!.first === first;
  const people = rows.filter((r) => r !== dates).map((r) => (again(r) ? r.map((c, i) => (inWeek(i) ? '' : c)) : r)).map((r) => r.map((c, i) => (inWeek(i) ? tidy(c).replace(FOUR_DIGITS, '$1:$2-$3:$4') : c)));
  const put = (change: (c: string) => string) => people.forEach((r) => r.forEach((c, i) => inWeek(i) && (r[i] = change(c))));
  const all = () => people.flatMap(raw).filter((c) => !FREE.test(c));
  // next to times "F" is free, but the early duty where others have "S" or "N"
  const letters = all().map((c) => c.toUpperCase()).filter((c) => /^\p{L}$/u.test(c));
  if (letters.includes('F') && letters.every((c) => 'FUKX'.includes(c))) put((c) => (/^f$/i.test(c) ? 'frei' : c));
  const numbers = all().filter((c) => NUMBER.test(c));
  if (numbers.length && !all().some((c) => rangesIn(c).length) && numbers.every((c) => Number(c.replace(',', '.')) <= 3)) {
    // 1 and 2 are the shifts, and 1 alone is a cross
    if (numbers.some((c) => c !== '1')) return { headers, rows };
    put((c) => (c === '1' ? 'x' : c));
  }
  if (new Set(all().flatMap(rangesIn).filter((t) => ON_THE_CLOCK[t])).size > 1) put((c) => c.replace(RANGE, (t, from, to) => ON_THE_CLOCK[`${from}-${to}`] ?? t));
  put(inWords);
  const school = (c: string) => SCHOOL.test(c);
  // a week in which many are on vacation is still a plan
  const filled = all().filter((c) => !/^(?:urlaub|krank(?:enstand)?|za|zeitausgleich|feiertag)$/i.test(c));
  if (filled.every(school) || filled.filter((c) => school(c) || said(c) != null || timesAndWork(c)).length * 2 <= filled.length) return { headers, rows };
  const joined = (r: string[]) => {
    const own = raw(r);
    const at = days.filter((_, i) => school(own[i]));
    const works = own.map((c) => !FREE.test(c) && !school(c));
    if (!works.some(Boolean)) return at.length ? 'Mo-Fr, Berufsschule geblockt' : own.some((c) => /^frei$/i.test(c)) ? 'frei' : '';
    const parts = own.map(said);
    const open = own.some((_, i) => works[i] && parts[i] == null) || (parts.includes('') && parts.some(Boolean));
    const groups: Array<{ days: number[]; text: string }> = [];
    own.forEach((c, i) => {
      if (!works[i]) return;
      // a comma would begin another day
      const text = (open && !parts[i] ? short(c.replace(/\s*,\s*/g, ' ')) : parts[i])!;
      const last = groups.at(-1);
      if (last && last.days.at(-1) === days[i] - 1 && last.text === text) last.days.push(days[i]);
      else groups.push({ days: [days[i]], text });
    });
    return [...groups.map((g) => `${spans(g.days)[0]}${g.text && ` ${g.days.length > 1 && LENGTH.test(g.text) ? 'je ' : ''}${g.text}`}`), ...(at.length ? [`Berufsschule ${spans(at).join(', ')}`] : [])].join(', ');
  };
  const merge = (r: string[], text: string) => [...Array.from({ length: first }, (_, i) => r[i] ?? ''), text, ...r.slice(first + days.length)];
  // "Küche" stands where the others have "Name"
  const sections = first === 1 && !!names[0] && rows.some((r) => again(r) && r[0]?.trim() && r[0].trim() !== names[0]);
  if (sections) return { headers: merge(['Name'], WEEK_HEADING), rows: [[names[0]], ...people].map((r) => merge(r, joined(r))) };
  return { headers: merge(names, WEEK_HEADING), rows: people.map((r) => merge(r, joined(r))) };
}

const near = (today: ISODate) => (a: ISODate, b: ISODate) => Math.abs(Date.parse(a) - Date.parse(today)) - Math.abs(Date.parse(b) - Date.parse(today));
/** The Monday of the week a plan is for, by the dates at its days or "KW 2"; null when it does not say. */
export function weekOf(lines: string[][], today: ISODate): ISODate | null {
  const at = lines.slice(0, 10).findIndex(weekIn);
  if (at < 0) return null;
  const { first, days } = weekIn(lines[at])!;
  const year = Number(today.slice(0, 4));
  const cells = (i: number) => days.map((_, k) => lines[i]?.[first + k] ?? '');
  // below and above only a line of dates: "8.00-12.00" is none
  const dated = [at, ...[at + 1, at - 1].filter((i) => datesBelow(cells(i), days))].flatMap((i) => days.map((day, k) => ({ day, text: cells(i)[k] }))).flatMap(({ day, text }) => {
    const iso = /\d{4}-\d\d-\d\d/.exec(text)?.[0];
    if (iso) return [((d) => d && isoWeekday(d) === day ? weekStart(d) : null)(readDate(iso, 2000))];
    const m = /(\d{1,2})\.\s?(\d{1,2})\.?(?:\s?(\d{4}|\d{2})(?!\d))?/.exec(text);
    if (!m) return [];
    const fitting = (m[3] ? [m[3]] : [year - 1, year, year + 1]).map((y) => readDate(`${m[1]}.${m[2]}.${y}`, 2000)).filter((d): d is ISODate => !!d && isoWeekday(d) === day && (!!m[3] || Math.abs(Date.parse(d) - Date.parse(today)) < 200 * 86_400_000)).sort(near(today));
    return [fitting[0] ? weekStart(fitting[0]) : null];
  });
  if (dated.length) return dated.every((d) => d === dated[0]) ? dated[0] : null;
  const week = /\b(?:kw|kalenderwoche|woche)\.? ?(\d{1,2})(?![\d.])(?:\s?[/-]?\s?(20\d\d))?/i.exec(lines.slice(0, at + 1).flat().join(' '));
  if (!week || Number(week[1]) < 1 || Number(week[1]) > 53) return null;
  // the 4th of January is always in the first one; "Woche 2" below "Februar" is another one
  if (/^woche/i.test(week[0]) && Number(week[1]) < 7 && /(?<!\p{L})(?:jänner|januar|feb(?:ruar|er)|märz|april|mai|juni|juli|august|september|oktober|november|dezember)(?!\p{L})/iu.test(lines.slice(0, at + 1).flat().join(' '))) return null;
  return (week[2] ? [Number(week[2])] : [year - 1, year, year + 1]).map((y) => addDays(weekStart(`${y}-01-04`), 7 * (Number(week[1]) - 1))).sort(near(today))[0];
}
