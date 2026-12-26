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
  /** Runs the company: the name may stand at the head of every page. */
  boss?: boolean;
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
  /** The name is clear, but the insurance number beside it is not known here and could not be compared. */
  likely: boolean;
}

const TITLES = /^(dr|mag|di|dipl|ing|dkfm|prof|bakk|bsc|msc|mba|ba|ma|llm|llb|phd|fh|herr|herrn|frau|fr|hr)$/;
/** "Di Marco" and "Li Ma" are names, "DI Kern" and "Kern, MA" have a title. */
const isTitle = (raw: string, norm: string) => TITLES.test(norm) && (!/^(di|ma|ba)$/.test(norm) || /^\W*[A-Z]{2}\W*$/.test(raw));
const fold = (s: string) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/đ/g, 'd')
    .replace(/ł/g, 'l')
    .replace(/ı/g, 'i')
    .replace(/ø/g, 'o')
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
  const words = dashes(name).split(/[\s,]+/).flatMap((raw) => tokens(raw).map((norm) => ({ norm, title: isTitle(raw, norm) })));
  while (words[0]?.title) words.shift();
  while (words[words.length - 1]?.title) words.pop();
  const t = words.map((w) => w.norm);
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
  /** Which column of its line. */
  col: number;
}
function wordsOf(text: string): Word[] {
  let cell = 0;
  return dashes(text)
    .split('\n')
    .flatMap((l, line) => l.split('\t').flatMap((c, col) => (cell++, c.split(/\s+/).flatMap((raw) => tokens(raw).map((norm) => ({ raw, norm, line, cell, col }))))));
}

/** Words before a name that say the page is for them, headings of a payslip, and words after which somebody else is meant. */
const RECIPIENT = /^(dienstnehmer(in|innen|s)?|arbeitnehmer(in|s)?|mitarbeiter(in|s)?|angestellter?|beschaeftigte[rn]?|bezieher(in)?|empfaenger(in)?|name|vorname|nachname|familienname|zuname|dn)$/;
const NAME = /^(name|vorname|nachname|familienname|zuname)$/;
const HEADING = /^(entgeltnachweis|lohnnachweis|gehaltsnachweis|lohnkonto|lohnabrechnung|gehaltsabrechnung|lohnzettel|gehaltszettel|jahreslohnzettel|bezugsabrechnung|verdienstabrechnung|entgeltabrechnung|abrechnung|fuer|januar|jaenner|februar|feber|maerz|april|mai|juni|juli|august|september|oktober|november|dezember)$/;
const SOMEBODY_ELSE = /^(dienstgeber(in)?|arbeitgeber(in)?|firma|unternehmen|betrieb|mandant(in)?|klient(in)?|vorgesetzte[rn]?|fuehrungskraft|(abteilungs|filial|betriebs|personal|team)?leit(er|erin|ung)|personalabteilung|sachbearbeit(er|erin|ung)|bearbeit(er|erin|et)|ansprechpartner(in)?|ansprechperson|kontakt|lohnverrechn(er|erin|ung)|personalverrechn(er|erin|ung)|erstellt|geprueft|freigegeben|geschaeftsfuehr(er|erin|ung)|inhaber(in)?|steuerberat(er|erin|ung)|unterschrift|telefon|tel|mail|e-mail)$/;
/** "e.U." comes apart into e and u. */
const LEGAL = /^(gmbh|gesmbh|eu|kg|og|ag|se|co|gesbr|keg|oeg)$/;
const COMPANY = /^(gmbh|gesmbh|eu|kg|og|ag|se|co|gesbr|keg|oeg|verein|sohn|soehne|partner|gastro|gastronomie|baeckerei|handel|handels|bau|transporte)$/;
const STREET = /(gasse|strasse|str|weg|platz|allee|ring|siedlung|zeile|promenade|kai|markt|hof|steig|graben|damm|ufer|lande|dorf|berg|feld|au)$/;
/** What stands behind "Dienstnehmer" in headings: "SV Dienstnehmer Anteil Laufend". */
const NO_NAME = /^(anteile?|beitrag|beitraege|nummer|nr|laufend|sonderzahlung(en)?|sv|svnr|svnummer|sv-.*|sozialversicherung.*|personal|personal(nr|nummer|stand|kosten)|personal-.*|steuer|steuer(klasse|nummer|nr|pflichtig)|lohn|lohn(art|arten|steuer|gruppe|konto|summe|stufe|zettel)|gehalt|gehalt(sgruppe|sstufe)?|eintritt|austritt|geburtsdatum|adresse|anschrift|kostenstelle|abteilung|taetigkeit|verwendung|brutto|netto|summe|gesamt|sehr|geehrter?)$/;
const AMOUNT = /(?<!\d)\d{1,3}(\.\d{3})*,\d\d(?!\d)/;

interface Named {
  /** The words with those around them, as shown to the human. */
  found: string;
  /** Nothing beside the name speaks against it: no further name, no list, no line break. */
  clean: boolean;
  /** What the place says: this is the recipient; unclear; or just the name, and where on the page. */
  who: 'recipient' | 'open' | `${number}/${number}`;
}

/** People named in the text as those it is for. The longer name wins where one contains the other. */
function namesIn(text: string, people: Candidate[], company: string[][]): { named: Map<string, Named>; stranger: boolean; heads: Set<string> } {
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
    if (!w || w.cell !== name.cell || isTitle(w.raw, w.norm) || RECIPIENT.test(w.norm) || HEADING.test(w.norm) || NO_NAME.test(w.norm)) return false;
    if (!after && /[:;.]$/.test(w.raw) && w.raw.length > 2) return false;
    if (/\d/.test(w.raw) || !/^[("]?\p{Lu}/u.test(w.raw)) return false;
    return !(after && STREET.test(w.norm) && w.norm.length > 4 && next && /^\d/.test(next.raw));
  };

  const grid: Word[][][] = lines.map(() => []);
  for (const w of list) (grid[w.line][w.col] ??= []).push(w);
  const columns = lines.map((l) => l.split('\t').length);
  /** The words above or below in the same column; null when the lines are divided differently. */
  const beside = (line: number, col: number, by: 1 | -1): Word[] | null => {
    const l = line + by;
    if (l < 0 || l >= lines.length) return [];
    return columns[l] === columns[line] || (columns[l] === 1 && col === 0) ? (grid[l][col] ?? []) : grid[l].flat().length ? null : [];
  };
  const street = (words: Word[] | null): boolean => !!words && words.length > 1 && (words.some((w, i) => STREET.test(w.norm) && /^\d/.test(words[i + 1]?.norm ?? '')) || housed(words));
  const housed = (words: Word[]) => words.length > 1 && /^\p{L}/u.test(words[0].raw) && /^\d+[a-z]?([/-]\w+)*[,;]?$/i.test(words[words.length - 1].raw) && !words.some((w) => RECIPIENT.test(w.norm) || HEADING.test(w.norm)) && words.slice(0, -1).some((w) => STREET.test(w.norm) || words.length === 2);
  const town = (words: Word[] | null) => !!words && /^(a-)?\d{4,5}$/.test(words[0]?.norm ?? '') && /^\p{Lu}/u.test(words[1]?.raw ?? '');
  const address = (line: number, col: number) => {
    const next = beside(line, col, 1);
    return street(next) && town(beside(line + 1, col, 1));
  };
  type Says = 'recipient' | 'heading' | 'else' | 'polite' | 'other' | 'nothing';
  /** What the words before a name say about it, read from the name backwards. */
  const says = (words: Word[]): Says => {
    let out: Says = 'nothing';
    for (let i = words.length - 1; i >= 0; i--) {
      const w = words[i];
      if (SOMEBODY_ELSE.test(w.norm)) return 'else';
      if (NAME.test(w.norm)) {
        // "Kontakt Name: ..." is no recipient either
        const before = says(words.slice(0, i));
        return before === 'nothing' ? 'recipient' : before;
      }
      if (RECIPIENT.test(w.norm)) return words.slice(0, i).some((x) => SOMEBODY_ELSE.test(x.norm) || /^(zustaendig(er|e)?|konto\w*|beguenstigter?|naechster?)$/.test(x.norm)) ? 'other' : 'recipient';
      if (HEADING.test(w.norm) && !/:$/.test(w.raw)) out = 'heading';
      else if (/^(herrn?|frau|fr|hr)$/.test(w.norm)) out = out === 'nothing' ? 'polite' : out;
      else if (!isTitle(w.raw, w.norm) && !/^(\d+|in|innen|des|der)$/.test(w.norm)) return 'other';
    }
    return out;
  };
  /** Whom the place of a name means. Only a clear sign makes it the recipient; everything unknown is left open. */
  const meant = (k: number, boss: boolean): Named['who'] | 'else' => {
    const { line, col, cell } = list[k];
    let here = says(list.slice(0, k).filter((w) => w.cell === cell));
    const left = col > 0 ? (grid[line][col - 1] ?? []) : [];
    // "Tel. 0316 123" beside the name has its own value; "Dienstnehmer" is still without one
    if (here === 'nothing' && left.length && !/\d/.test(left[left.length - 1].norm)) here = says(left);
    if (here === 'else') return 'else';
    if (here === 'other') return 'open';
    const label = list.slice(0, k).filter((w) => w.line === line).pop();
    if (here === 'recipient' && !(label && NAME.test(label.norm))) return 'recipient';
    let above = beside(line, col, -1);
    if (above === null) return here === 'recipient' ? 'recipient' : 'open';
    let up = says(above);
    if (up === 'polite') [here, above, up] = ['polite', beside(line - 1, col, -1), says(beside(line - 1, col, -1) ?? [])];
    if (up === 'else') return 'else';
    if (here === 'recipient' && up === 'other' && above && (/:$/.test(above[above.length - 1].raw) || above.some((w) => /fragen$|^(wenden|ansprech.*|zustaendig.*)$/.test(w.norm)))) return 'open';
    if (here === 'recipient' || up === 'recipient') return 'recipient';
    if (up === 'other' && /:$/.test(above?.[above.length - 1]?.raw ?? '')) return 'open';
    if (!boss && (here === 'heading' || up === 'heading' || address(line, col))) return 'recipient';
    return here === 'nothing' || here === 'polite' ? `${line}/${col}` : 'open';
  };
  const bosses = new Set(people.filter((p) => p.boss).map((p) => p.id));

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
        const after = list.slice(end, end + 4).filter((w) => w.cell === last.cell);
        const suffix = after.slice(0, 3).some((w) => (/,$/.test(last.raw) ? LEGAL : COMPANY).test(w.norm)) || (after[0]?.norm === 'e' && after[1]?.norm === 'u');
        const who = suffix ? 'else' : meant(k, bosses.has(id));
        if (who === 'else') continue;
        const broken = /-$/.test(last.raw) || /^-/.test(first.raw) || /^-/.test(list[end]?.raw ?? '') || (list[k - 1]?.line === first.line - 1 && /\p{L}-$/u.test(list[k - 1].raw));
        const clean = first.cell === last.cell && !broken && !alsoName(list[k - 1], first, false) && !alsoName(list[end], last, true, list[end + 1]) && !inList(first.line);
        const found = list.slice(Math.max(0, k - 2), end + 2).map((w) => w.raw).filter((w, x, l) => w !== l[x - 1]).join(' ');
        const known = named.get(id);
        // the clearest place counts
        const worth = (n: Omit<Named, 'found'>) => (n.clean ? (n.who === 'recipient' ? 3 : n.who === 'open' ? 1 : 2) : 0);
        if (!known || worth({ clean, who }) > worth(known)) named.set(id, { found, clean, who });
      }
    }
    for (const h of hits) taken[h] = true;
    i += same.length;
  }
  // "Dienstnehmer: Paula Neumann" names somebody, also when the app does not know her, and so does the line below "Frau"
  const looksLikeName = (words: Word[]) => words.length > 1 && words.every((w) => /^\p{Lu}\p{L}/u.test(w.raw) && !/\d/.test(w.raw) && !RECIPIENT.test(w.norm) && !HEADING.test(w.norm) && !SOMEBODY_ELSE.test(w.norm) && !NO_NAME.test(w.norm) && !COMPANY.test(w.norm)) && !words.some((w) => taken[list.indexOf(w)]);
  const stranger = list.some((w, k) => {
    if (!RECIPIENT.test(w.norm) && !/^(herrn?|frau)$/.test(w.norm)) return false;
    if (NAME.test(w.norm) && !/:$/.test(w.raw) && list.some((x) => x.cell === w.cell && x !== w)) return false;
    const rest = list.slice(k + 1).filter((x) => x.cell === w.cell && !isTitle(x.raw, x.norm));
    const digits = (x: Word) => /^(\d+|nr|no|in|innen)$/.test(x.norm);
    while (rest.length && digits(rest[0])) rest.shift();
    const next = rest.length ? rest : list.filter((x) => x.line === w.line && x.col === w.col + 1 && !RECIPIENT.test(x.norm));
    const person = (l: Word[]) => { const k = l.filter((x) => !digits(x) && !/^(von|van|de|da|del|della|di|el|al|der|den|dos|ter|zu|zum)$/i.test(x.raw)); return looksLikeName(k.slice(0, 2)) || (k.length > 1 && /^\p{Lu}\p{L}/u.test(k[0].raw) && !NO_NAME.test(k[0].norm) && !RECIPIENT.test(k[0].norm) && !HEADING.test(k[0].norm) && !COMPANY.test(k[0].norm) && !taken[list.indexOf(k[0])] && /^\p{Lu}(\.|['’]\p{L}+)$/u.test(k[1].raw)); };
    return person(next.slice(0, 5)) || (!rest.length && person((beside(w.line, w.col, 1) ?? []).filter((x) => !isTitle(x.raw, x.norm)).slice(0, 5)));
  });
  // a name with an address below: somebody unknown, or the head of the paper
  const heads = new Set<string>();
  grid.forEach((cells, line) => cells.forEach((c, col) => {
    const words = c.filter((x) => !isTitle(x.raw, x.norm));
    if (words.length <= 6 && looksLikeName(words) && (address(line, col) || (street(beside(line, col, 1)) && beside(line, col, 1)!.some((w) => STREET.test(w.norm))))) heads.add(words.map((x) => x.norm).join(' '));
  }));
  return { named, stranger, heads };
}

const SV = /(?<!\d)\d{4}[ ./-]{0,3}\d{2}[ ./-]?\d{2}[ ./-]?\d{2}(?!\d)/g;
const svNumbers = (text: string) => [...new Set((dashes(text).replace(/\t/g, ' ').match(SV) ?? []).map((x) => x.replace(/\D/g, '')).filter((x) => validateSvNumber(x).ok))];
const SV_LABEL = /(?<![a-zäöüß])(?:(?:sv|vs|vers|versicherungs|sozialversicherungs|sozialvers)[ .-]*(?:nummer|nr|no)|vnr)(?![a-zäöüß])/i;
const NUMBER = String.raw`(?<![a-zäöüß])(?:personal|pers|p|dienstnehmer|dn|mitarbeiter|ma)[ .-]*(?:nummer|nr|no|id)(?![a-zäöüß])\.?`;
const LABELLED = new RegExp(String.raw`${NUMBER}[\s:]*([a-z0-9][a-z0-9./-]*)`, 'gi');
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
  /** A number is announced here, whether or not it could be read. */
  svLabel: boolean;
  numberLabel: boolean;
  /** All insurance numbers, and what stands behind or below the word for a personnel number. */
  seen: string[];
  near: Set<string>;
  heads: Set<string>;
}
/** Family name and first name each behind or below its own label: put together as one line. */
function joined(text: string): string {
  const lines = text.split('\n').map((l) => l.split('\t').map((c) => c.trim()));
  const value = (label: RegExp): { at: number; is: string } | null => {
    for (let i = 0; i < lines.length; i++) {
      for (let k = 0; k < lines[i].length; k++) {
        const m = lines[i][k].match(label);
        if (!m) continue;
        const is = m[1] || (lines[i + 1]?.length === lines[i].length ? lines[i + 1][k] : '');
        if (/^\p{Lu}[\p{L}'’ -]+$/u.test(is) && !/name/i.test(is)) return { at: i, is };
      }
    }
    return null;
  };
  const last = value(/^(?:(?:familien-?|nach-?|zu-?)(?:name)?[ /]*(?:oder|und)?[ /]*)+(?:name)?[ :]*(.*)$/i);
  const first = value(/^vornamen?[ :]*(.*)$/i);
  if (!last || !first || Math.abs(last.at - first.at) > 1) return '';
  // "Ehepartner" above: these are not the names of the recipient
  const above = tokens((lines[Math.min(last.at, first.at) - 1] ?? []).join(' '));
  return above.some((w) => SOMEBODY_ELSE.test(w) || /^(ehepartner|partner|kind(er)?|konto.*|vertret.*)/.test(w)) ? '' : `\nDienstnehmer: ${last.is} ${first.is}`;
}
function signs(raw: string, people: Candidate[], company: string[][]): Signs {
  const text = raw + joined(raw);
  const seen = svNumbers(text);
  const labelled = new Set(Array.from(dashes(text).matchAll(LABELLED), (m) => plainNo(m[1])).filter((n) => /\d/.test(n)));
  const sv = people.filter((p) => p.svNumber && seen.includes(p.svNumber));
  const { named, stranger, heads } = namesIn(text, people, company);
  return { names: named, stranger, sv: sv.map((p) => p.id), foreignSv: seen.length > new Set(sv.map((p) => p.svNumber)).size, numbers: people.filter((p) => p.personnelNo && labelled.has(plainNo(p.personnelNo))).map((p) => p.id), labelled, svLabel: SV_LABEL.test(dashes(text)), numberLabel: new RegExp(NUMBER, 'i').test(dashes(text)), seen, near: new Set(Array.from(dashes(text).matchAll(new RegExp(`${NUMBER}[^\\n]*(?:\\n[^\\n]*)?`, 'gi')), (m) => m[0].split(/\s+/).map(plainNo)).flat()), heads };
}

/** How much of what stands on a page also stands on the other: payslips of two people share nearly all their labels. */
function alike(a: Set<string>, b: Set<string>): number {
  let same = 0;
  for (const w of a) if (b.has(w)) same++;
  return a.size ? same / a.size : 0;
}
const labels = (text: string) => new Set(tokens(text).filter((t) => /[a-z]{3}/.test(t)));
const nobody = (people: string[], blank = false): PageGuess => ({ userId: null, by: null, found: null, people, blank, follows: false, likely: false });

/** One guess per page of every file. "company" = names of the company itself. */
export function assignPages(files: Array<{ name: string; pages: string[] }>, people: Candidate[], company: string[] = []): PageGuess[][] {
  const firm = company.map(tokens).filter((c) => c.length > 1);
  const read = files.map((f) => ({ file: signs(f.name.replace(/\.pdf$/i, '').replace(/_/g, ' '), people, firm), pages: f.pages.map((t) => signs(t, people, firm)) }));
  // who stands on every page beside the others is the employer or the contact, not the recipient
  const all = read.flatMap((r) => r.pages).filter((p) => p.names.size);
  const everywhere = new Set(people.map((p) => p.id).filter((id) => all.length > 2 && all.every((p) => p.names.has(id))));
  const paper = new Set([...(all.length > 2 ? all[0].heads : [])].filter((h) => read.every((r) => r.pages.every((p) => p.heads.has(h)))));
  const byId = new Map(people.map((p) => [p.id, p]));

  return read.map(({ file, pages }, f) => {
    const words = files[f].pages.map(labels);
    // no label, but at the same place of each page stands somebody else: that is where the recipient stands
    const places = new Map<string, string[]>();
    for (const p of pages) for (const [id, n] of p.names) if (n.clean) places.set(n.who, [...(places.get(n.who) ?? []), id]);
    const always = (who: string) => who.includes('/') && places.get(who)!.length > 2 && new Set(places.get(who)).size === places.get(who)!.length;
    const inFile = [...new Set([...file.sv, ...file.names.keys()])];
    const fileOf = inFile.length === 1 && !file.foreignSv ? inFile[0] : null;
    const guess = (p: Signs): PageGuess => {
      const hints = [...new Set([...p.sv, ...p.names.keys(), ...p.numbers])];
      const own = hints.filter((id) => !everywhere.has(id) || p.sv.includes(id) || p.numbers.includes(id));
      const stranger = p.stranger || [...p.heads].some((h) => !paper.has(h));
      if (!hints.length) return nobody([], !p.foreignSv && !p.labelled.size && !stranger);
      const give = (id: string, by: PageGuess['by']): PageGuess => ({ userId: id, by, found: p.names.get(id)?.found ?? null, people: [], blank: false, follows: false, likely: false });
      if (p.numbers.length > 1) return nobody(hints);
      // name and insurance number say the same: then "stranger" was a heading or the paper
      if (p.sv.length === 1 && own.length === 1 && !p.foreignSv && (p.names.has(p.sv[0]) || !stranger)) return give(p.sv[0], 'sv');
      if (p.sv.length || stranger) return nobody(hints);
      const named = [...p.names.keys()].filter((id) => !everywhere.has(id));
      const numbered = named.filter((id) => p.numbers.includes(id));
      // two of one name: the personnel number tells which
      const id = named.length === 1 ? named[0] : numbered.length === 1 && named.every((x) => p.names.get(x)!.found === p.names.get(numbered[0])!.found) ? numbered[0] : null;
      if (!id || (p.numbers.length && !p.numbers.includes(id))) return nobody(hints);
      const { clean, who } = p.names.get(id)!;
      if (!clean || !(who === 'recipient' || p.numbers.length || always(who) || (who !== 'open' && fileOf === id))) return nobody(hints);
      // a number is announced that is not the one of this person
      const { svNumber, personnelNo } = byId.get(id)!;
      if (personnelNo && !p.numbers.length && (p.labelled.size || (p.numberLabel && !p.near.has(plainNo(personnelNo))))) return nobody(hints);
      if (svNumber && (p.foreignSv || p.svLabel)) return nobody(hints);
      // an insurance number that cannot be compared: name and personnel number are enough, the name alone is not
      if (p.foreignSv && !p.numbers.length) return { ...nobody(hints), people: [id], found: p.names.get(id)!.found, likely: own.length === 1 };
      return give(id, p.numbers.length ? 'number' : 'name');
    };
    let guesses = pages.map(guess);
    // one person has one insurance number: with two of them on pages of one name, the name is that of somebody else
    const idOf = (g: PageGuess) => g.userId ?? (g.likely ? g.people[0] : null);
    const numbersOf = (id: string | null) => new Set(guesses.flatMap((g, i) => (id && idOf(g) === id ? pages[i].seen : [])));
    guesses = guesses.map((g) => (g.by !== 'sv' && idOf(g) && numbersOf(idOf(g)).size > 1 ? nobody([idOf(g)!]) : g));
    // the same person on several payslips of one file, known by the name alone: more likely the name of somebody else
    guesses = guesses.map((g, i) => ((g.by === 'name' || g.likely) && guesses.some((x, k) => k !== i && idOf(x) === idOf(g) && alike(words[i], words[k]) >= 0.8 && alike(words[k], words[i]) >= 0.8) ? nobody([idOf(g)!]) : g));
    // a second page looks like neither the first page of a payslip nor the page before it
    const heads = guesses.map((g, i) => !i || !g.blank);
    guesses.forEach((g, i) => {
      if (!heads[i]) heads[i] = words[i].size < 2 || ['netto', 'auszahlung', 'auszahlungsbetrag'].some((w) => words[i].has(w)) || guesses.some((_, k) => (heads[k] || k === i - 1) && k !== i && alike(words[i], words[k]) >= 0.4);
    });
    // the number alone can be that of the whole file; then it has a heading or looks like the one before it
    const numbered = (t: string) => /\b(seite|blatt)[ \t]*(nr\.?[ \t]*)?([2-9]|\d\d)\b/.test(fold(t)) && !/abrechnung|lohnzettel|gehaltszettel/.test(fold(t));
    const says = (t: string) => /\b(fortsetzung|uebertrag)\b/.test(fold(t));
    guesses = guesses.map((g, i) => ({ ...g, follows: i > 0 && g.blank && (says(files[f].pages[i]) || (!heads[i] && numbered(files[f].pages[i]))) }));
    // the name of the file speaks for pages without any sign, and against a page that says something else
    const id = fileOf;
    if (!id) return guesses;
    // a collective file may be called after the owner
    if (byId.get(id)!.boss) return guesses.map((g) => (g.blank ? { ...g, people: [id], blank: false, follows: false } : g));
    const found = new Set(guesses.flatMap((g) => [g.userId, ...g.people]).filter(Boolean));
    const several = words.some((a, i) => words.some((b, k) => k > i && a.size > 1 && alike(a, b) >= 0.8 && alike(b, a) >= 0.8));
    const alone = !several && [...found].every((x) => x === id) && guesses.every((g) => g.userId || g.people.length || g.blank);
    return guesses.map((g): PageGuess => {
      if (g.blank && alone) return { userId: id, by: 'file', found: null, people: [], blank: false, follows: false, likely: false };
      if (g.userId && g.userId !== id && g.by !== 'sv') return nobody([g.userId, id]);
      return !g.userId && g.people.length && !g.people.includes(id) ? { ...g, people: [...g.people, id], likely: false } : g;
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
