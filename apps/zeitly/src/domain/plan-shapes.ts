import { weekday, weekIn } from './week-grid';

/** Plans as people draw them, brought into one shape: a line for each person, a column for each day. */
const RANGE = /\d{1,2}(?:[:.]\d{2})? ?(?:uhr|h)? ?(?:[-–—]|bis) ?\d{1,2}/i;
const DATE = /^(?:\d{4}-\d\d-\d\d|\d{1,2}\.\s?\d{1,2}\.?(?:\s?\d{2,4})?)$/;
/** What may stand on a day of a plan. */
const DUTY = /^(?:\p{L}{1,3}\d{0,2}|frei|urlaub|krank(?:enstand)?|berufsschule|[x✓✔–—/-]+)$/iu;
/** Headings of a timesheet, not of people. */
const NO_PERSON = /^(?:von|bis|beginn|start|anfang|ende?|pausen?|kommen|gehen|stunden|std\.?|dauer|summe|gesamt|soll|ist|saldo|projekt|tätigkeit|kunde|ort|notiz|bemerkung(?:en)?|anmerkung(?:en)?|uhrzeit|zeit(?:en)?|öffnungszeiten)$/i;
const filled = (c: string | undefined): string => c?.trim() ?? '';

/** "Anna", "Bert" as headings and the days below each other: the other way round. */
function turned(lines: string[][]): string[][] {
  if (lines.slice(0, 10).some((l) => weekIn(l))) return lines;
  for (const k of [0, 1]) {
    const day = (i: number) => weekday(filled(lines[i]?.[k]));
    const from = lines.slice(0, 12).findIndex((_, i) => day(i));
    if (from < 1) continue;
    let to = from;
    while (day(to + 1) > day(to)) to++;
    if (to - from < 2) continue;
    const head = lines[from - 1];
    const days = Array.from({ length: to - from + 1 }, (_, i) => lines[from + i]);
    const dated = days.every((r) => DATE.test(filled(r[k + 1])));
    const people = head.flatMap((c, j) => (j > k + (dated ? 1 : 0) && filled(c) ? [j] : []));
    const cells = people.flatMap((j) => days.map((r) => filled(r[j]))).filter(Boolean);
    if (!people.length || people.some((j) => !/\p{L}{2}/u.test(head[j]) || NO_PERSON.test(filled(head[j]))) || !cells.length || cells.filter((c) => RANGE.test(c) || DUTY.test(c)).length * 2 <= cells.length) continue;
    return [
      ...lines.slice(0, from - 1),
      ['Name', ...days.map((r) => `${filled(r[k])}${dated ? ` ${filled(r[k + 1])}` : ''}`)],
      ...people.map((j) => [filled(head[j]), ...days.map((r) => filled(r[j]))]),
      // sums per person say nothing any more
      ...lines.slice(to + 1).filter((r) => !/^(?:summe|gesamt|stunden|std\.?|soll|ist|saldo)/i.test(filled(r[k]))),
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
