/** How a list may name a person: address, personnel number, "Anna Huber", "Huber Anna" or "Huber, Anna". */
export const listKey = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

export const personKeys = (u: { name: string; email?: string | null; personnelNo?: string | null }): string[] =>
  [u.email, u.personnelNo, u.name, u.name.split(' ').reverse().join(' '), u.name.replace(/^(.*) (\S+)$/, '$2, $1')].flatMap((k) => (k ? [listKey(k)] : []));

/** „Huber“, „Maier“ und 3 weitere */
export const quoted = (names: string[], most = 6): string => names.slice(0, most).map((n) => `„${n}“`).join(', ') + (names.length > most ? ` und ${names.length - most} weitere` : '');

/** What somebody has said about a pasted list that does not tell whose it is. */
export interface ListAnswers {
  /** Are the names it may have people? */
  people: boolean | null;
  /** All of it belongs to one person. */
  one: boolean;
}
export const UNANSWERED: ListAnswers = { people: null, one: false };

interface Named {
  id: string;
  name: string;
  email: string | null;
  personnelNo: string | null;
}
const TITLE = /^(?:frau|herr|fr|hr|mag|dr|ing|dipl|bsc|msc|mba)(?:\(?fh\)?|a)?\.?$|^(?:di|ba|ma)\.$/;
/**
 * Who a name in a list is. `sure`: exactly this person. `likely`: the only one of whom it can be a part, such as "Vera",
 * "V. Mehl" or "Frau Mehl" for Vera Mehl; somebody has to look at that.
 */
export function whoIs(name: string, users: Named[]): { sure: string | null; likely: string | null } {
  const key = listKey(name);
  const exact = key ? users.filter((u) => personKeys(u).includes(key)) : [];
  if (exact.length) return { sure: exact.length === 1 ? exact[0].id : null, likely: null };
  const words = key.split(/[\s,]+/).filter((w) => w && !TITLE.test(w));
  const part = words.some((w) => !/^\p{L}\.?$/u.test(w))
    ? users.filter((u) => ((own) => words.every((w) => own.some((x) => x === w || (/^\p{L}\.$/u.test(w) && x.startsWith(w[0])))))(listKey(u.name).split(' ')))
    : [];
  return { sure: null, likely: part.length === 1 ? part[0].id : null };
}
