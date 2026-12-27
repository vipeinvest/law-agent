/** How a list may name a person: address, personnel number, "Anna Huber", "Huber Anna" or "Huber, Anna". */
export const listKey = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

export const personKeys = (u: { name: string; email?: string | null; personnelNo?: string | null }): string[] =>
  [u.email, u.personnelNo, u.name, u.name.split(' ').reverse().join(' '), u.name.replace(/^(.*) (\S+)$/, '$2, $1')].flatMap((k) => (k ? [listKey(k)] : []));
