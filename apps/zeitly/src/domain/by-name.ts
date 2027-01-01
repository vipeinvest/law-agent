const german = new Intl.Collator('de', { numeric: true });

/**
 * The order in which people look for a name: Ö next to O, small letters next to capital ones, "Büro 2" before "Büro 10".
 * Done here and not by the database, as its order depends on how it was set up: some put Ö and Š after Z.
 */
export const byName = (a: { name: string }, b: { name: string }): number => german.compare(a.name, b.name);
