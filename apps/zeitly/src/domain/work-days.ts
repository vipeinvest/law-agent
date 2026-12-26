/** Work days the way people write them into a list: "Mo-Fr", "Sa, So", "Mittwoch bis Sonntag", "nach Dienstplan". */
const NAMES = ['montags?', 'dienstags?', 'mittwochs?', 'donnerstags?', 'freitags?', 'samstags?|sonnabends?', 'sonntags?'];
const SHORT = ['mo', 'di', 'mi', 'do', 'fr', 'sa', 'so'];
const CHANGING = /^(dienstplan|schichtplan|plan|schichtdienst|wechseldienst|turnus|turnusdienst|wechselnde?|variabel|unterschiedlich|flexibel)$/;
const dayOf = (word: string) => 1 + Math.max(SHORT.indexOf(word), NAMES.findIndex((re) => new RegExp(`^(?:${re})$`).test(word)));

/** ISO weekdays, 'plan' for changing days by the roster, or null when the text names no days. */
export function parseWorkDays(text: string): number[] | 'plan' | null {
  const t = text.trim().toLowerCase();
  // only these words: "macht den Dienstplan" says something else
  const words = t.split(/[^\p{L}]+/u).filter(Boolean);
  if (words.some((w) => CHANGING.test(w)) && words.every((w) => CHANGING.test(w) || /^(je|nach|laut|lt|gemäß|dem|tage)$/.test(w))) return 'plan';
  const days = new Set<number>();
  for (const part of t.replace(/\s*(?:[-–—]|\bbis\b)\s*/g, '-').split(/[\s,;/+&]+|\bund\b/).filter(Boolean)) {
    const ends = part.split('-').map((w) => dayOf(w.replace(/\.$/, '')));
    if (ends.length > 2 || ends.some((d) => !d)) return null;
    for (let d = ends[0]; ; d = (d % 7) + 1) {
      days.add(d);
      if (d === ends[ends.length - 1]) break;
    }
  }
  return days.size ? [...days].sort() : null;
}
