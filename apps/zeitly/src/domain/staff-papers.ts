/** Papers in a staff list, such as "Ausweis gültig bis" or "Staplerschein": they become qualifications, with the day until which they are good. */

const END = /[\s,:(-]*(?<!\p{L})(?:gültig(?:keit)?(?: bis)?|gilt bis|bis|ablauf(?:datum)?|läuft ab(?: am)?)\)?\s*$/iu;
const PAPER = /schein$|ausweis|erste[ -]?hilfe|ersthelfer|zertifikat|befähigung|führerschein|^fs$|berechtigung|registrierung|brandschutz|^hacc?p/i;
/** Papers about residence, health or the contract are no qualification, whatever their end is. */
const OTHER = /aufenthalt|bewilligung|visum|personalausweis|reisepass|^pass|arbeitserlaubnis|impf|gesundheit|attest|krank|behindert|schwanger|vertrag|befrist|saison|probe|urlaub|karenz|kündig|schutz ?frist|miete|lehrzeit|studien|steuer/i;
const YES = /^(ja|j|x|✓|✔|vorhanden|unbefristet|unbegrenzt|ok)$/i;
const NO = /^(nein|n|-|–|—|keine?[nr]?|fehlt|nicht vorhanden|0)$/i;

/** "Ausweis gültig bis" is about the "Ausweis". */
export const paperName = (heading: string): string => heading.trim().replace(END, '').trim().slice(0, 60);

/** What stands in a cell: until when it is held (null: without end), false for not at all, undefined when that is unclear. */
export function paperIn(cell: string, readEnd: (s: string) => string | null): string | null | false | undefined {
  const text = cell.trim().replace(/^(?:gültig )?bis /i, '');
  if (!text || NO.test(text)) return false;
  return YES.test(text) ? null : (readEnd(text) ?? undefined);
}

/** The columns with papers, without those that are something else already. */
export function paperColumns(headers: string[], rows: string[][], taken: Set<number>, readEnd: (s: string) => string | null): number[] {
  return headers.flatMap((h, i) => {
    const name = paperName(h);
    if (taken.has(i) || !name || OTHER.test(h) || !(PAPER.test(name) || END.test(h))) return [];
    const cells = rows.map((r) => r[i]?.trim() ?? '').filter(Boolean);
    const clear = cells.filter((c) => paperIn(c, readEnd) !== undefined).length;
    // a heading that only speaks of an end needs days below it
    const held = cells.some((c) => (PAPER.test(name) ? paperIn(c, readEnd) !== false : !!paperIn(c, readEnd)));
    return held && clear * 2 >= cells.length ? [i] : [];
  });
}

const JOB = /^(funktion|position|tätigkeit|beruf|berufsgruppe|berufsbezeichnung|verwendung|rolle)$/i;
/** More kinds than that are descriptions and nothing a roster could ask for. */
const KINDS = 12;
export const isJob = (heading: string): boolean => JOB.test(heading.trim());

/** Columns that say what somebody works as, in a few words that come again: "Koch", "aHPh". */
export function jobColumns(headers: string[], rows: string[][], taken: Set<number>): number[] {
  return headers.flatMap((h, i) => {
    const kinds = new Set(rows.map((r) => r[i]?.trim().toLowerCase() ?? '').filter(Boolean));
    return !taken.has(i) && isJob(h) && kinds.size > 0 && kinds.size <= KINDS && [...kinds].every((k) => /\p{L}/u.test(k) && k.length <= 60) ? [i] : [];
  });
}

/** One word as it is for everybody: "Trainerin", "Trainer" and "Trainer:in" are "trainer", "Köchin" is "koch". */
function anybody(word: string): { key: string; form: 'm' | 'f' | 'both'; /** as typed, without what stands for women */ stem: string } {
  const same = (w: string) => w.toLowerCase().replace(/[äöü]/g, (c) => ({ ä: 'a', ö: 'o', ü: 'u' })[c]!).replace(/e$/, '');
  const stem = word.replace(/(?<=\p{L}{3})(?:(?:[:*_]|\/-?)in(?:nen)?|\(in\))$|(?<=mann)\/-?frau$/iu, '');
  if (stem !== word) return { key: same(stem), form: 'both', stem };
  if (/.{3}in$/iu.test(word)) return { key: same(word.slice(0, -2)), form: 'f', stem: word };
  if (/.{3}frau$/iu.test(word)) return { key: same(`${word.slice(0, -4)}mann`), form: 'f', stem: word };
  return { key: same(word), form: 'm', stem: word };
}
const wordsOf = (job: string) => job.split(' ').map(anybody);
const keyOf = (job: string) => wordsOf(job).map((w) => w.key).join(' ');

/** "Trainer / Empfang" are two jobs, "Klasse B, C" and "LKW/PKW" are none of their own. */
function jobsIn(cell: string): string[] {
  const text = /^[-–—\s]*$/.test(cell) ? '' : cell.normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, 60).trim();
  // "Kaufmann/frau" and "Ein-/Verkauf" are one
  const parts = text.split(/[,;+]|(?<!(?:^|[ ,;+])(?:Ein|An|Vor|Nach|Auf|Ab|Innen|Außen)|-)\/(?! ?-?\p{Ll})/u).map((p) => p.trim());
  const apart = parts.every((p) => /^\p{L}[\p{L}\d .:*&()/-]+[^-]$/u.test(p) && p !== p.toUpperCase());
  return apart ? parts : text ? [text] : [];
}

/** What the people of a list work as, one entry for each cell. Men and women with the same job get the same name: the one the company has already, else "Trainer:in". */
export function jobNames(cells: string[], known: string[] = []): string[][] {
  const all = cells.map(jobsIn);
  const groups = new Map<string, string[]>();
  for (const job of all.flat()) groups.set(keyOf(job), [...(groups.get(keyOf(job)) ?? []), job]);
  const there = new Map<string, string>();
  for (const name of known) if (!there.has(keyOf(name))) there.set(keyOf(name), name);
  const own = new Map(known.map((name) => [name.toLowerCase(), name]));

  const names = new Map<string, string | null>();
  for (const [key, jobs] of groups) {
    const typed = jobs.map(wordsOf);
    const words = typed[0].map((_, i) => {
      const forms = typed.map((t) => t[i]);
      if (new Set(forms.map((w) => `${w.form} ${w.stem.toLowerCase()}`)).size === 1) return null; // written alike by everybody
      const [m, f, both] = (['m', 'f', 'both'] as const).map((form) => forms.find((w) => w.form === form)?.stem);
      const man = m ?? both;
      if (!man || !(f || both)) return undefined; // two words that only look alike
      return !f || f.toLowerCase() === `${man.toLowerCase()}in` ? `${man}:in` : `${man}/${f}`;
    });
    names.set(key, words.includes(undefined) || words.every((w) => w === null) ? null : words.map((w, i) => w ?? jobs[0].split(' ')[i]).join(' '));
  }
  return all.map((jobs) => [...new Set(jobs.map((job) => own.get(job.toLowerCase()) ?? there.get(keyOf(job)) ?? names.get(keyOf(job)) ?? job))]);
}
