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
const MAX_CODES = 12;
const CLOCK = '(\\d{1,2})(?:[:.](\\d{2}))?';
const SPAN = `${CLOCK} ?(?:uhr|h)? ?(?:[-–—]|bis) ?${CLOCK}(?: ?(?:uhr|h)(?!\\p{L}))?`;
const SPANS = `${SPAN}(?: ?(?:und|u\\.|[/,+&]) ?${SPAN})?`;
/** One or two words: "Frühdienst", "langer Tag". */
const LABEL = '(\\p{L}[\\p{L}.-]{1,24}(?: \\p{L}[\\p{L}.-]{1,24})?)';
const LEGEND = /^(?:legende|kürzel|erklärung|dienste?|dienstzeiten|schichten?|zeiten)(?!\p{L})/iu;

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

/** What a line says about a letter: "F = 6-14", "F Frühdienst 6-14 Uhr", "Frühdienst (F): 6-14", "F = Frühdienst". */
function meaning(line: string, code: string): { times?: string; label?: string } | null {
  const c = `(?<![\\p{L}\\d])${code}(?![\\p{L}\\d])`;
  const behind = new RegExp(`${c} ?[=:)–-]? ?(?:${LABEL} ?[:=(,]? ?)?(${SPANS})`, 'iu').exec(line);
  const inside = new RegExp(`${LABEL} ?\\(${code}\\) ?[:=]? ?(${SPANS})?`, 'iu').exec(line);
  const m = inside ?? behind;
  if (m?.[2]) return { times: timesIn(m[2]) ?? undefined, label: m[1] };
  const only = inside?.[1] ?? new RegExp(`${c} ?[=:] ?${LABEL}`, 'iu').exec(line)?.[1];
  return only ? { label: only } : null;
}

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
  const isSpan = (c: string) => new RegExp(`^(?:${SPANS}|${CLOCK} ?h?)$`, 'iu').test(tidy(c).slice(0, 60));
  const plain = (c: string) => !c.trim() || CODE.test(c.trim()) || isSpan(c) || /^(?:frei|[-–—/]+|✓|✔|urlaub|krank)$/i.test(c.trim());
  // somebody with a name and nothing but duties, or the legend with a letter in each cell
  const person = (r: string[]) => r.some((c, i) => !inWeek(i) && /\p{L}{2}/u.test(c) && !LEGEND.test(c.trim())) && r.every((c, i) => !inWeek(i) || plain(c)) && r.some((c, i) => inWeek(i) && c.trim());

  const below = lines.slice(at + 1);
  const count = new Map<string, number>();
  const cells = below.flatMap((r) => r.filter((c, i) => inWeek(i) && c.trim()).map((c) => c.trim()));
  const all = [...new Set(cells.filter((c) => CODE.test(c)).map(key))];
  if (!all.length || all.length > MAX_CODES * 2) return none;

  // the legend may stand above or below; its lines are no people
  const text = lines.map((r, i) => (i === at || person(r) ? '' : tidy(r.map((c) => c.slice(0, 200)).filter((c) => c.trim()).join(' ')).slice(0, 400)));
  const said = new Map<string, { times?: string; label?: string }>();
  const legend = new Set<number>();
  text.forEach((line, i) => {
    if (!line) return;
    for (const code of all) {
      const m = meaning(line, code);
      if (!m) continue;
      legend.add(i);
      const before = said.get(code);
      said.set(code, { times: before?.times ?? m.times, label: before?.label ?? m.label });
    }
  });

  const duties = lines.flatMap((r, i) => (i > at && !legend.has(i) ? r.filter((c, k) => inWeek(k) && c.trim()).map((c) => c.trim()) : []));
  const given = new Map(Object.entries(known.given).map(([c, t]) => [key(c), t]));
  const saved = new Map(Object.entries(known.saved).map(([c, t]) => [key(c), t]));
  const told = (c: string) => given.has(c) || !!said.get(c);
  for (const c of duties) if (CODE.test(c) && (!AWAY.test(c) || told(key(c)))) count.set(key(c), (count.get(key(c)) ?? 0) + 1);
  // "F" alone next to times or crosses is a day off
  const others = duties.some((c) => isSpan(c) || /^[x✓✔]$/i.test(c));
  if (count.size === 1 && count.has('F') && others && !told('F')) return none;
  if (!count.size || count.size > MAX_CODES) return none;

  const codes = [...count].map(([code, n]): PlanCode => {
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
  const work = duties.filter((c) => isSpan(c) || /^[x✓✔]$/i.test(c)).length;
  const letters = [...count.values()].reduce((a, b) => a + b, 0);
  const mostly = letters > work;
  // a few letters in a plan with times stay what they are
  const open = codes.filter((c) => !c.times || c.unread);
  if (open.length && (mostly || given.size)) return { lines, codes, ask: true };
  const clear = codes.filter((c) => c.times);
  if (!clear.length) return none;
  const times = new Map(clear.map((c) => [c.code, c.times]));
  return {
    lines: lines.map((r, i) => (legend.has(i) ? r.map(() => '') : i <= at ? r : r.map((c, k) => (inWeek(k) && c.trim() ? (times.get(key(c)) ?? (mostly && /^x$/i.test(c.trim()) ? 'frei' : c)) : c)))),
    codes: clear,
    ask: false,
  };
}
