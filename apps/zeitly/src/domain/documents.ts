/**
 * Whose page is it? Reads the text of a collective PDF from payroll page by page. A payslip that reaches the wrong person
 * cannot be taken back, so a page is given to somebody only when everything on it points to that one person; else a human decides.
 */
import { validateSvNumber } from './onboarding';

export const DOCUMENT_KINDS = ['payslip', 'annual', 'other'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export interface Candidate {
  id: string;
  /** As in the master data, and as in the questionnaire. */
  names: string[];
  svNumber: string | null;
  personnelNo: string | null;
}
export interface PageGuess {
  userId: string | null;
  by: 'sv' | 'number' | 'name' | 'file' | null;
  /** The words that were recognised, with those around them. */
  found: string | null;
  /** Several people, or signs that contradict each other. */
  people: string[];
  /** Nobody is named here. */
  blank: boolean;
  /** And it looks like the second page of what stands before it, not like a payslip of somebody unknown. */
  follows: boolean;
}

const TITLES = /^(dr|mag|di|dipl|ing|dkfm|prof|bakk|bsc|msc|mba|ba|ma|llm|llb|phd|fh|herr|herrn|frau|fr|hr)$/;
const fold = (s: string) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
/** All the dashes a program may write are one hyphen, and those only for breaking a line too. */
const dashes = (s: string) => s.replace(/[\u00ad\u2010-\u2015\u2212]/g, '-');
/** A hyphen belongs to the name: "Huber-Klein" is not "Huber". */
const tokens = (s: string) =>
  fold(dashes(s))
    .replace(/[^a-z0-9-]+/g, ' ')
    .split(' ')
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter(Boolean);

/** "Tobias Kern" and "Kern Tobias"; a single word is no name. */
function spellings(name: string): string[][] {
  const t = tokens(name).filter((x) => !TITLES.test(x));
  if (t.length < 2) return [];
  const out = [t];
  for (let i = 1; i < t.length; i++) out.push([...t.slice(i), ...t.slice(0, i)]);
  return out;
}

interface Word {
  raw: string;
  norm: string;
  /** Line and column: a name does not go on in the next one. */
  line: number;
  cell: number;
}
function wordsOf(text: string): Word[] {
  let cell = 0;
  return dashes(text)
    .split('\n')
    .flatMap((l, line) => l.split('\t').flatMap((c) => (cell++, c.split(/\s+/).flatMap((raw) => tokens(raw).map((norm) => ({ raw, norm, line, cell }))))));
}

/** Words before a name that say whose it is, and after which somebody else is meant. */
const RECIPIENT = /^(dienstnehmer(in|innen)?|arbeitnehmer(in)?|mitarbeiter(in)?|angestellter?|empfaenger(in)?|name|vorname|nachname|familienname|zuname|lohnabrechnung|gehaltsabrechnung|lohnzettel|abrechnung|fuer|an|von|dn)$/;
const SOMEBODY_ELSE = /^(dienstgeber(in)?|arbeitgeber(in)?|firma|unternehmen|betrieb|mandant(in)?|klient(in)?|vorgesetzter?|fuehrungskraft|abteilungsleit(er|erin|ung)|leitung|leiter(in)?|sachbearbeit(er|erin|ung)|bearbeit(er|erin|et)|ansprechpartner(in)?|ansprechperson|kontakt|lohnverrechn(er|erin|ung)|personalverrechn(er|erin|ung)|erstellt|geschaeftsfuehr(er|erin|ung)|inhaber(in)?|steuerberat(er|erin|ung)|unterschrift|telefon|tel|mail|e-mail)$/;
/** "e.U." comes apart into e and u. */
const COMPANY = /^(gmbh|gesmbh|eu|kg|og|ag|se|co|gesbr|keg|oeg|verein|sohn|soehne|partner|gastro|gastronomie|baeckerei|handel|handels|bau|transporte)$/;
const STREET = /(gasse|strasse|str|weg|platz|allee|ring|siedlung|zeile|promenade|kai|markt|hof|steig|graben|damm|ufer|lande|dorf|berg|feld|au)$/;
const AMOUNT = /(?<!\d)\d{1,3}(\.\d{3})*,\d\d(?!\d)/;

interface Named {
  /** The words with those around them, as shown to the human. */
  found: string;
  /** Nothing beside the name speaks against it. */
  sure: boolean;
}

/** People named in the text as those it is for. The longer name wins where one contains the other. */
function namesIn(text: string, people: Candidate[], company: string[][]): { named: Map<string, Named>; stranger: boolean } {
  const list = wordsOf(text);
  const lines = dashes(text).split('\n');
  const taken = list.map(() => false);
  const named = new Map<string, Named>();
  const at = (i: number, name: string[]) => name.every((t, k) => list[i + k]?.norm === t);
  // the name of the company is not the person it is called after
  for (const c of company) for (let i = 0; c.length && i < list.length; i++) if (at(i, c)) c.forEach((_, k) => (taken[i + k] = true));

  /** What a line is made of; the lines of a list look the same. */
  const shape = (l: string) => l.trim().split(/\s+/).map((w) => (/\d/.test(w) ? '9' : /^\p{L}/u.test(w) ? 'A' : '-')).join('');
  const inList = (line: number) => {
    if (AMOUNT.test(lines[line])) return true;
    const s = shape(lines[line]);
    return s.startsWith('9') && lines.some((l, k) => k !== line && shape(l) === s);
  };
  /** Another word that could belong to the name: "Paul" in "Paul Martin Steiner". */
  const alsoName = (w: Word | undefined, name: Word, after: boolean, next?: Word) => {
    if (!w || w.cell !== name.cell || TITLES.test(w.norm) || RECIPIENT.test(w.norm)) return false;
    if (!after && /[:;.]$/.test(w.raw) && w.raw.length > 2) return false;
    if (/\d/.test(w.raw) || !/^[("]?\p{Lu}/u.test(w.raw)) return false;
    return !(after && STREET.test(w.norm) && w.norm.length > 4 && next && /^\d/.test(next.raw));
  };

  const all = people.flatMap((p) => p.names.flatMap(spellings).map((name) => ({ id: p.id, name }))).sort((a, b) => b.name.length - a.name.length);
  for (let i = 0; i < all.length; ) {
    const same = all.filter((x) => x.name.length === all[i].name.length);
    const hits: number[] = [];
    for (const { id, name } of same) {
      for (let k = 0; k + name.length <= list.length; k++) {
        const end = k + name.length;
        if (!at(k, name) || taken.slice(k, end).some(Boolean)) continue;
        for (let x = k; x < end; x++) hits.push(x);
        const [first, last] = [list[k], list[end - 1]];
        const before = list.slice(0, k).filter((w) => w.cell === first.cell || (w.line === first.line && w.cell === first.cell - 1)).map((w) => w.norm);
        const label = [...before].reverse().find((w) => SOMEBODY_ELSE.test(w) || RECIPIENT.test(w)) ?? '';
        const after = list.slice(end, end + 4).filter((w) => w.cell === last.cell);
        const suffix = after.slice(0, 3).some((w) => COMPANY.test(w.norm)) || (after[0]?.norm === 'e' && after[1]?.norm === 'u');
        if (SOMEBODY_ELSE.test(label) || suffix) continue;
        const broken = /-$/.test(last.raw) || /^-/.test(first.raw) || /^-/.test(list[end]?.raw ?? '') || (list[k - 1]?.line === first.line - 1 && /\p{L}-$/u.test(list[k - 1].raw));
        const sure = first.cell === last.cell && !broken && !alsoName(list[k - 1], first, false) && !alsoName(list[end], last, true, list[end + 1]) && !inList(first.line);
        const found = list.slice(Math.max(0, k - 2), end + 2).map((w) => w.raw).filter((w, x, l) => w !== l[x - 1]).join(' ');
        if (!named.get(id)?.sure) named.set(id, { found, sure });
      }
    }
    for (const h of hits) taken[h] = true;
    i += same.length;
  }
  // "Dienstnehmer: Paula Neumann" names somebody, also when the app does not know her
  const stranger = list.some((w, k) => {
    if (!/^(dienstnehmer(in)?|arbeitnehmer(in)?|mitarbeiter(in)?|name|herrn?|frau)$/.test(w.norm) || (w.norm === 'name' && !/:$/.test(w.raw))) return false;
    const next = list.slice(k + 1, k + 6).filter((x) => x.line === w.line && !TITLES.test(x.norm)).slice(0, 2);
    return next.length === 2 && next.every((x) => /^\p{Lu}\p{L}/u.test(x.raw) && !RECIPIENT.test(x.norm)) && !next.some((x) => taken[list.indexOf(x)]);
  });
  return { named, stranger };
}

const SV = /(?<!\d)\d{4}[ ./-]?\d{2}[ ./-]?\d{2}[ ./-]?\d{2}(?!\d)/g;
const svNumbers = (text: string) => [...new Set((dashes(text).replace(/\t/g, ' ').match(SV) ?? []).map((x) => x.replace(/\D/g, '')).filter((x) => validateSvNumber(x).ok))];
const LABELLED = /(?<![a-zäöüß])(?:personal|pers\.?|dienstnehmer|dn|mitarbeiter|ma)[ -]*(?:nummer|nr|no)\b\.?[ \t:]*([a-z0-9][a-z0-9./-]*)/gi;
const plainNo = (s: string) => s.toLowerCase().replace(/^0+(?=.)/, '').replace(/[./-]+$/, '');

interface Signs {
  names: Map<string, Named>;
  stranger: boolean;
  /** People whose insurance number stands here, and whether there is one of somebody else. */
  sv: string[];
  foreignSv: boolean;
  /** People whose personnel number stands here, and all numbers that do. */
  numbers: string[];
  labelled: Set<string>;
}
function signs(text: string, people: Candidate[], company: string[][]): Signs {
  const seen = svNumbers(text);
  const labelled = new Set(Array.from(dashes(text).matchAll(LABELLED), (m) => plainNo(m[1])).filter((n) => /\d/.test(n)));
  const sv = people.filter((p) => p.svNumber && seen.includes(p.svNumber));
  const { named, stranger } = namesIn(text, people, company);
  return { names: named, stranger, sv: sv.map((p) => p.id), foreignSv: seen.length > new Set(sv.map((p) => p.svNumber)).size, numbers: people.filter((p) => p.personnelNo && labelled.has(plainNo(p.personnelNo))).map((p) => p.id), labelled };
}

/** How much of what stands on a page also stands on the other: payslips of two people share nearly all their labels. */
function alike(a: Set<string>, b: Set<string>): number {
  let same = 0;
  for (const w of a) if (b.has(w)) same++;
  return a.size ? same / a.size : 0;
}
const labels = (text: string) => new Set(tokens(text).filter((t) => /[a-z]{3}/.test(t)));
const nobody = (people: string[], blank = false): PageGuess => ({ userId: null, by: null, found: null, people, blank, follows: false });

/** One guess per page of every file. "company" = names of the company itself. */
export function assignPages(files: Array<{ name: string; pages: string[] }>, people: Candidate[], company: string[] = []): PageGuess[][] {
  const firm = company.map(tokens).filter((c) => c.length > 1);
  const read = files.map((f) => ({ file: signs(f.name.replace(/\.pdf$/i, '').replace(/_/g, ' '), people, firm), pages: f.pages.map((t) => signs(t, people, firm)) }));
  // who stands on every page beside the others is the employer or the contact, not the recipient
  const all = read.flatMap((r) => r.pages).filter((p) => p.names.size);
  const everywhere = new Set(people.map((p) => p.id).filter((id) => all.length > 2 && all.every((p) => p.names.has(id))));
  const byId = new Map(people.map((p) => [p.id, p]));

  return read.map(({ file, pages }, f) => {
    const words = files[f].pages.map(labels);
    const guess = (p: Signs): PageGuess => {
      const hints = [...new Set([...p.sv, ...p.names.keys(), ...p.numbers])];
      if (!hints.length) return nobody([], !p.foreignSv && !p.labelled.size && !p.stranger);
      const give = (id: string, by: PageGuess['by']): PageGuess => ({ userId: id, by, found: p.names.get(id)?.found ?? null, people: [], blank: false, follows: false });
      // any number of somebody else, known or not, leaves the page to a human
      if (p.foreignSv || p.stranger || p.numbers.length > 1) return nobody(hints);
      if (p.sv.length) return hints.length === 1 ? give(p.sv[0], 'sv') : nobody(hints);
      const named = [...p.names.keys()].filter((id) => !everywhere.has(id));
      const numbered = named.filter((id) => p.numbers.includes(id));
      // two of one name: the personnel number tells which
      const id = named.length === 1 ? named[0] : numbered.length === 1 && named.every((x) => p.names.get(x)!.found === p.names.get(numbered[0])!.found) ? numbered[0] : null;
      if (!id || !p.names.get(id)!.sure || (p.numbers.length && !p.numbers.includes(id))) return nobody(hints);
      if (byId.get(id)!.personnelNo && p.labelled.size && !p.numbers.length) return nobody(hints);
      return give(id, p.numbers.length ? 'number' : 'name');
    };
    let guesses = pages.map(guess);
    // the same person on several payslips of one file, known by the name alone: more likely the name of somebody else
    guesses = guesses.map((g, i) => (g.by === 'name' && guesses.some((x, k) => k !== i && x.userId === g.userId && alike(words[i], words[k]) >= 0.8 && alike(words[k], words[i]) >= 0.8) ? nobody([g.userId!]) : g));
    // a second page looks like neither the first page of a payslip nor the page before it
    const heads = guesses.map((g, i) => !i || !g.blank);
    guesses.forEach((g, i) => {
      if (!heads[i]) heads[i] = words[i].size < 2 || ['netto', 'auszahlung', 'auszahlungsbetrag'].some((w) => words[i].has(w)) || guesses.some((_, k) => (heads[k] || k === i - 1) && k !== i && alike(words[i], words[k]) >= 0.4);
    });
    guesses = guesses.map((g, i) => ({ ...g, follows: g.blank && !heads[i] }));
    // the name of the file speaks for pages without any sign, and against a page that says something else
    const named = [...new Set([...file.sv, ...file.names.keys()])];
    const id = named.length === 1 && !file.foreignSv ? named[0] : null;
    if (!id) return guesses;
    const found = new Set(guesses.flatMap((g) => [g.userId, ...g.people]).filter(Boolean));
    const several = words.some((a, i) => words.some((b, k) => k > i && a.size > 1 && alike(a, b) >= 0.8 && alike(b, a) >= 0.8));
    const alone = !several && [...found].every((x) => x === id) && guesses.every((g) => g.userId || g.people.length || g.blank);
    return guesses.map((g): PageGuess => {
      if (g.blank && alone) return { userId: id, by: 'file', found: null, people: [], blank: false, follows: false };
      return g.userId && g.userId !== id && g.by !== 'sv' ? nobody([g.userId, id]) : g;
    });
  });
}

const MONTHS = ['jaenner', 'feber', 'maerz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
const GERMAN: Record<string, number> = { januar: 1, februar: 2 };
/** Months a text names ("Dezember 2026", "12/2026"), as "2026-12". Days such as 24.12.2026 are left out. */
export function monthsIn(text: string): string[] {
  const t = fold(text);
  const out = new Set<string>();
  const add = (y: string, m: number) => m >= 1 && m <= 12 && out.add(`${y}-${String(m).padStart(2, '0')}`);
  for (const m of t.matchAll(/([a-z]+)[ ./-]+(20\d\d)(?!\d)/g)) add(m[2], GERMAN[m[1]] ?? MONTHS.indexOf(m[1]) + 1);
  for (const m of t.matchAll(/(?<![\d.])(\d{1,2})[/.](20\d\d)(?![\d])/g)) add(m[2], Number(m[1]));
  return [...out].sort();
}
