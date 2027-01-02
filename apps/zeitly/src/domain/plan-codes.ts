import { weekIn } from './week-grid';

/** A plan with letters for its duties: "F" is the early one. What they mean stands below the plan, in the templates of the roster, or somebody says it once. */
export interface PlanCode {
  code: string;
  /** "06:00-14:00", "08:00-12:00 und 16:00-20:00" or "frei"; empty when nobody knows. */
  times: string;
  /** What the plan calls it: "Frühdienst". */
  label?: string;
  /** On how many days of the plan. */
  count: number;
  /** What was typed is no time. */
  unread?: true;
}
export interface Codes {
  /** Typed just now; nothing typed: no duty. */
  given: Record<string, string>;
  /** From the last plan. */
  saved: Record<string, string>;
  templates: Array<{ name: string; times: string }>;
}

const CODE = /^(?:\p{L}{1,2}|\p{Lu}{3})\d{0,2}$/u;
/** Letters that say why somebody is not there, in most plans. */
const AWAY = /^(?:x|u|ur|url|ul|k|kr|krk|ko|ks|za|bs|rt|ft|ja|mo|di|mi|do|fr|sa|so)$/i;
/** What a legend calls a day without a duty, and the word the plan has for it. */
const OFF: Array<[RegExp, string]> = [[/urlaub/i, 'Urlaub'], [/^krank/i, 'krank'], [/schule/i, 'BS'], [/^zeitausgleich/i, 'ZA'], [/^(?:dienst)?frei|^ruhe|^feiertag/i, 'frei']];
const MAX_CODES = 12;
const CLOCK = '(\\d{1,2})(?:[:.](\\d{2}))?';
const SPAN = `${CLOCK} ?(?:uhr|h)? ?(?:[-–—]|bis) ?${CLOCK}(?: ?(?:uhr|h)(?!\\p{L}))?`;
const SPANS = `${SPAN}(?: ?(?:und|u\\.|[/,+&]) ?${SPAN})?`;
const LEGEND = /^(?:legende|kürzel|erklärung|dienste?|dienstzeiten|schichten?|zeiten)(?!\p{L})/iu;

/** Lines that count: how many are there early, late, in all. */
const COUNTS = /^(?:[σ∑]|summe|gesamt|total|anzahl|besetzung|bedarf|soll|ist|personen|köpfe|(?:früh|spät|nacht|tag|mittel|zwischen|vormittag|nachmittag)(?:dienst|schicht)?e?)(?!\p{L})/iu;

const tidy = (c: string) => c.trim().replace(/\s+/g, ' ');
/** "6-14 und 16-20 Uhr" as the app writes it; null when it is no time. */
function timesIn(text: string): string | null {
  const t = tidy(text);
  if (/^(?:frei|[-–—]+)?$/i.test(t)) return 'frei';
  if (/^(?:urlaub|krank)$/i.test(t)) return t;
  const found = [...t.matchAll(new RegExp(SPAN, 'giu'))];
  if (!found.length || found.length > 2 || !/^(?:[\s,;/+&]|und|u\.)*$/i.test(t.replace(new RegExp(SPAN, 'giu'), ''))) return null;
  const clock = (h: string, m = '00') => (Number(h) < 24 || (Number(h) === 24 && m === '00') ? (Number(m) < 60 ? `${h.padStart(2, '0')}:${m}` : null) : null);
  const spans = found.map((m) => [clock(m[1], m[2]), clock(m[3], m[4])]);
  return spans.every(([a, b]) => a && b && a !== b) ? spans.map((s) => s.join('-')).join(' und ') : null;
}

/** Three shifts as the face of a clock shows them. */
const ON_THE_CLOCK: Record<string, string> = { '06:00-02:00': '06:00-14:00', '02:00-10:00': '14:00-22:00', '10:00-06:00': '22:00-06:00' };

/** What a legend says about a letter. */
interface Entry { code: string; times?: string; label?: string; /** "U", "Urlaub" in two cells: may be somebody on vacation. */ weak?: boolean }
const LETTERS = '((?!(?:Mo|Di|Mi|Do|Fr|Sa|So)(?!\\p{L}))(?:\\p{L}{1,2}|\\p{Lu}{3})\\d{0,2})(?![\\p{L}\\d])';
const HOURS = SPANS.replace(/uhr/g, '[Uu]hr');
const TIME = '(\\d{1,2}[:.]\\d{2})';
const NAMED = '(\\p{L}[\\p{L}.-]{1,24}(?: \\p{L}[\\p{L}.-]{1,24}(?![\\p{L}.-]| ?[=:(]))?)';
/** "| " stands between two cells. Each: the expression, and where it has the letter, the name and the times. */
const ENTRIES: Array<{ at: RegExp; code: number; label?: number; times?: number; until?: number; weak?: true }> = [
  // "F = 6-14", "F Frühdienst 6-14 Uhr"
  { at: new RegExp(`${LETTERS} ?[=:)|–-]? ?(?:${NAMED} ?[:=(,|]? ?)?(${HOURS})(?![\\d:])\\)?`, 'uy'), code: 1, label: 2, times: 3 },
  // the same with "von" and "bis" in cells of their own
  { at: new RegExp(`${LETTERS} ?[=:|] ?(?:${NAMED} ?\\| ?)?${TIME} ?\\| ?${TIME}(?![\\d:])`, 'uy'), code: 1, label: 2, times: 3, until: 4 },
  // "Frühdienst (F): 6-14"
  { at: new RegExp(`${NAMED} ?\\|? ?\\(${LETTERS}\\) ?[:=|]? ?(${HOURS})?`, 'uy'), code: 2, label: 1, times: 3 },
  // "Frühdienst", "F", "6-14"
  { at: new RegExp(`((?:[Ff]rüh|[Ss]pät|[Nn]acht|[Tt]ag|[Mm]ittel|[Zz]wischen)\\p{L}*) ?\\| ?${LETTERS} ?\\| ?(${HOURS})(?![\\d:])`, 'uy'), code: 2, label: 1, times: 3 },
  // "F = Frühdienst"
  { at: new RegExp(`${LETTERS} ?[=:] ?${NAMED}`, 'uy'), code: 1, label: 2 },
  { at: new RegExp(`${LETTERS} ?[|–-] ?(?=\\p{L}{3})(?!\\p{Lu}{3}(?!\\p{L}))${NAMED}`, 'uy'), code: 1, label: 2, weak: true },
];
const BETWEEN = /(?:[\s,;|/()•·*.–-]|und(?!\p{L}))*(?:\d{1,2}(?:[.,]\d{1,2})? ?(?:h|[Ss]td\.?|Stunden|[Mm]in\.?|Minuten)(?!\p{L})(?: ?Pause)?(?:[\s,;|/()•·*.–-])*)?/uy;
/** What a line says about letters, if it says nothing else; null for any other line. */
function legendLine(line: string): Entry[] | null {
  const found: Entry[] = [];
  let pos = LEGEND.exec(line)?.[0].length ?? 0;
  if (pos && /[:=]/.test(line[pos] ?? '')) pos++;
  const skip = () => ((BETWEEN.lastIndex = pos), (pos += BETWEEN.exec(line)?.[0].length ?? 0));
  // the time before the letter: "6-14", "F"
  const turned = [...line.matchAll(new RegExp(`(${HOURS}) ?[=:|]? ?${LETTERS}`, 'gu'))];
  if (turned.length && !line.slice(pos).replace(new RegExp(`(${HOURS}) ?[=:|]? ?${LETTERS}`, 'gu'), '').replace(/[\s,;|/]/g, '')) return turned.map((m) => ({ code: m.at(-1)!, times: timesIn(m[1]) ?? undefined }));
  for (skip(); pos < line.length; skip()) {
    const hit = ENTRIES.map((e) => ((e.at.lastIndex = pos), { e, m: e.at.exec(line) })).find((x) => x.m);
    if (!hit) return null;
    const { e, m } = hit;
    const times = e.times && m![e.times] ? (timesIn(e.until ? `${m![e.times]}-${m![e.until]}` : m![e.times]) ?? undefined) : undefined;
    found.push({ code: m![e.code], times, label: e.label ? m![e.label] : undefined, ...(e.weak && (m![0].includes('|') || !OFF.some(([fits]) => fits.test(m![e.label!]))) && { weak: true }) });
    pos += m![0].length;
  }
  return found.length ? found : null;
}
/** Inside other words only what has a sign between the letter and the time counts: "Dienstplan KW 5 (F = 6-14)". */
const inWords = (line: string): Entry[] =>
  [...line.matchAll(new RegExp(`(?<![\\p{L}\\d])${LETTERS} ?[=:] ?(?:${NAMED} ?[:=(,|]? ?)?(${HOURS})(?![\\d:])`, 'gu'))].map((m) => ({ code: m[1], label: m[2], times: timesIn(m[3]) ?? undefined }));

/** The letters a line explains, if it says nothing else. */
export const explains = (cells: string[]): string[] | undefined => legendLine(cells.filter((c) => c.trim()).map((c) => tidy(c.slice(0, 200))).join(' | ').slice(0, 400))?.map((e) => e.code);

const fits = (code: string, name: string) => {
  const [c, n] = [code.toLowerCase(), name.trim().toLowerCase()];
  return c.length === 1 || /^.d$/.test(c) ? n.startsWith(c[0]) && (c.length === 1 || /dienst/.test(n)) : false;
};

/** The plan with times where it has letters; `ask` when somebody has to say what they mean before anything can be read. */
export function planCodes(lines: string[][], known: Codes): { lines: string[][]; codes: PlanCode[]; ask: boolean } {
  const none = { lines, codes: [], ask: false };
  const at = lines.slice(0, 10).findIndex((l) => weekIn(l));
  if (at < 0) return none;
  const { first, days } = weekIn(lines[at])!;
  const inWeek = (i: number) => i >= first && i < first + days.length;
  const key = (c: string) => c.trim().toUpperCase();
  const isSpan = (c: string) => new RegExp(`^(?:${SPANS}|${CLOCK} ?h?|\\d{1,2}(?:[.,]\\d{1,2})? ?(?:h|std\\.?|stunden?)?|\\d{4} ?[-–—] ?\\d{4})$`, 'iu').test(tidy(c).slice(0, 60));
  const nameOf = (r: string[]) => r.slice(0, first).map((c) => c.trim()).filter((c) => /\p{L}/u.test(c)).at(-1) ?? '';
  const lineOf = (cells: string[]) => cells.filter((c) => c.trim()).map((c) => tidy(c.slice(0, 200))).join(' | ').slice(0, 400);

  const cells = lines.slice(at + 1).flatMap((r) => r.filter((c, i) => inWeek(i) && c.trim()).map((c) => c.trim()));
  const all = new Set(cells.filter((c) => CODE.test(c)).map(key));
  if (!all.size || all.size > MAX_CODES * 2) return none;

  // the legend may stand above, below or beside the plan; its lines are no people
  const said = new Map<string, { times?: string; label?: string }>();
  const take = (entries: Entry[]) => {
    for (const e of entries) {
      const before = said.get(key(e.code));
      said.set(key(e.code), { times: before?.times ?? e.times, label: before?.label ?? e.label });
    }
    return true;
  };
  const sure = (entries: Entry[] | null) => !!entries?.some((e) => !e.weak && (all.has(key(e.code)) || (!e.times && !!e.label) || (!!e.label && !!e.times)));
  // whoever has a name and anything in the days that is no explanation is somebody
  const person = (r: string[]) => /\p{L}{2}/u.test(nameOf(r)) && !LEGEND.test(nameOf(r)) && r.some((c, i) => inWeek(i) && c.trim() && !inWords(tidy(c.slice(0, 200))).length);
  const legend = new Set<number>();
  const text = lines.map((r, i) => (i === at || weekIn(r) ? '' : lineOf(r)));
  const parsed = text.map((line) => (line ? legendLine(line) : null));
  text.forEach((line, i) => {
    if (!line) return;
    const words = person(lines[i]) ? [] : inWords(line);
    if (sure(parsed[i]) ? take(parsed[i]!) : words.length && take(words)) legend.add(i);
  });
  // next to them also what alone could be something else: "U", "Urlaub" or "Kürzel", "von", "bis"
  const filled = text.flatMap((line, i) => (line ? [i] : []));
  for (const order of [filled, [...filled].reverse()])
    order.forEach((i, n) => {
      if (legend.has(i) || !legend.has(order[n - 1])) return;
      const entries = parsed[i]?.every((e) => /^\p{Lu}/u.test(e.code) && !/\p{Ll}/u.test(e.code)) ? parsed[i] : null;
      if (entries ? take(entries) : /^(?:legende|kürzel|code|dienst|schicht|bezeichnung|bedeutung|name|zeit(?:en)?|von|bis|beginn|ende|pause|[\s|:])+$/i.test(text[i])) legend.add(i);
    });
  // beside the plan it stands in the lines of the people
  const beside = new Set<string>();
  const columns = new Set<number>();
  for (const weak of [false, true])
    lines.forEach((r, i) => {
      if (i <= at || legend.has(i)) return;
      for (let k = first + days.length; k < r.length; k++) {
        if (!r[k]?.trim() || beside.has(`${i}/${k}`)) continue;
        const entries = legendLine(lineOf(r.slice(k)));
        if (!entries || !(sure(entries) || (weak && columns.has(k)))) continue;
        take(entries);
        columns.add(k);
        for (let j = k; j < r.length; j++) beside.add(`${i}/${j}`);
      }
    });
  for (const k of columns) lines.forEach((r, i) => i >= at && LEGEND.test(r[k]?.trim() ?? '') && beside.add(`${i}/${k}`));

  // "Früh 2 2 1": how many are there
  const number = (c: string) => /^(?:\d{1,2}|[-–—])?$/.test(c.trim());
  const counts = new Set(
    lines.flatMap((r, i) => {
      const own = r.filter((_, k) => inWeek(k));
      const name = nameOf(r);
      return i > at && !legend.has(i) && own.every(number) && own.some((c) => /\d/.test(c)) && (COUNTS.test(name) || (CODE.test(name) && all.has(key(name)))) ? [i] : [];
    }),
  );
  const count = new Map<string, number>();
  const duties = lines.flatMap((r, i) => (i > at && !legend.has(i) && !counts.has(i) ? r.filter((c, k) => inWeek(k) && c.trim()).map((c) => c.trim()) : []));
  const given = new Map(Object.entries(known.given).map(([c, t]) => [key(c), t]));
  const saved = new Map(Object.entries(known.saved).map(([c, t]) => [key(c), t]));
  const off = new Map([...said].flatMap(([c, m]) => ((word) => (word && !m.times && !given.has(c) ? [[c, word] as const] : []))(OFF.find(([fits]) => fits.test(m.label ?? ''))?.[1])));
  // a cross that is explained as work is still a cross
  const told = (c: string) => given.has(c) || (!!said.get(c) && !off.has(c) && (c !== 'X' || !!said.get(c)!.times));
  const isDuty = (c: string) => told(c) || /\d/.test(saved.get(c) ?? '');
  for (const c of duties) if (CODE.test(c) && !off.has(key(c)) && (!AWAY.test(c) || isDuty(key(c)))) count.set(key(c), (count.get(key(c)) ?? 0) + 1);
  // "F" alone next to times or crosses is a day off
  const others = duties.some((c) => isSpan(c) || /^[x✓✔]$/i.test(c));
  if (count.size === 1 && count.has('F') && others && !told('F')) return none;
  if (!count.size || count.size > MAX_CODES) return none;

  const read = [...count].map(([code, n]): PlanCode => {
    const label = said.get(code)?.label;
    const more = { ...(label && { label }), count: n };
    if (given.has(code)) {
      const times = timesIn(given.get(code)!);
      return times === null ? { code, times: given.get(code)!, ...more, unread: true } : { code, times, ...more };
    }
    const exact = known.templates.filter((t) => key(t.name) === code);
    const near = exact.length ? exact : known.templates.filter((t) => fits(code, t.name));
    return { code, times: said.get(code)?.times ?? timesIn(saved.get(code) || '?') ?? (near.length === 1 ? (timesIn(near[0].times) ?? '') : ''), ...more };
  });
  const faces = new Set(read.map((c) => c.times).filter((t) => ON_THE_CLOCK[t]));
  const codes = faces.size > 1 ? read.map((c) => ({ ...c, times: ON_THE_CLOCK[c.times] ?? c.times })) : read;
  const work = duties.filter((c) => isSpan(c) || /^[x✓✔]$/i.test(c)).length;
  const letters = [...count.values()].reduce((a, b) => a + b, 0);
  const mostly = letters > work;
  // a few letters in a plan with times stay what they are
  const open = codes.filter((c) => !c.times || c.unread);
  if (open.length && (mostly || given.size)) return { lines, codes, ask: true };
  const clear = codes.filter((c) => c.times);
  if (!clear.length) return none;
  const times = new Map([...off, ...clear.map((c) => [c.code, c.times] as const)]);
  /** "S 14-20": this one is shorter today. */
  const own = (c: string) => ((m) => (m && times.has(key(m[1])) ? timesIn(m[2]) : null))(new RegExp(`^${LETTERS} ?[(:]? ?(${HOURS})\\)?$`, 'u').exec(tidy(c).slice(0, 60)));
  const day = (c: string) => times.get(key(c)) ?? (mostly && /^x$/i.test(c.trim()) && !said.has('X') ? 'frei' : (own(c) ?? c));
  return {
    lines: lines.map((r, i) => (legend.has(i) || counts.has(i) ? r.map(() => '') : r.map((c, k) => (beside.has(`${i}/${k}`) ? '' : i > at && !weekIn(r) && inWeek(k) && c.trim() ? day(c) : c)))),
    codes: clear,
    ask: false,
  };
}
