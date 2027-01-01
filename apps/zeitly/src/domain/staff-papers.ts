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
