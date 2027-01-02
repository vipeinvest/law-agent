/** Parts of academic and trade titles, as they stand before or after a name. */
const PARTS = new Set(['di', 'dipl', 'ing', 'dr', 'mag', 'prof', 'univ', 'bmstr', 'arch', 'fh', 'tu', 'msc', 'bsc', 'ma', 'ba', 'mba', 'bed', 'med', 'phd', 'llm', 'mmag', 'ddr', 'dkfm', 'priv', 'doz', 'hon', 'ass', 'habil', 'techn', 'jur', 'phil', 'rer', 'nat', 'pharm', 'vet', 'oec', 'soc', 'mont', 'kommr', 'mst', 'a', 'in']);
const made = (word: string) => word.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
/** "Ing.", "DI(FH)", "Mag.a" */
const isTitle = (word: string): boolean => ((p) => p.length > 0 && p.every((x) => PARTS.has(x)) && !/^(a|in)$/.test(p[0]))(made(word));
/** Written as nobody writes a first name: with a dot, or in capitals. "Di" and "Mag" could be names. */
const sure = (word: string) => /\./.test(word) || /^DI\b|^(D?DR|ING|MMAG)$/.test(word);

/** The title before a name and the rest of it. */
export function splitTitle(name: string): { title: string; name: string } {
  const words = name.trim().split(/\s+/);
  let n = 0;
  while (n < words.length - 1 && isTitle(words[n]) && (sure(words[n]) || (words.length - n > 2 && /^(d?dr|ing|m?mag|prof)$/i.test(words[n])))) n++;
  return { title: words.slice(0, n).join(' '), name: words.slice(n).join(' ') };
}

/** What to call somebody: the first name. With only a title and a surname it stays as it is, nobody wants to be called "Huber". */
export function callName(name: string): string {
  const plain = name.trim().replace(/^(frau|herrn?) +(?=\S+ +\S)/i, '');
  const rest = splitTitle(plain);
  return rest.title && !rest.name.includes(' ') ? plain : rest.name.split(' ')[0];
}

/** Words of a name, without "Frau" and without titles: "Dipl.-Ing. Steiner Jakob" and "DI Jakob Steiner" are the same. */
export function plainWords(text: string): string[] {
  const words = text.toLowerCase().replace(/^(fr|hr|frau|herrn?)\b\.? */, '').split(/[\s,]+/).filter(Boolean);
  const names = words.filter((w) => !isTitle(w));
  return names.length ? names : words;
}
