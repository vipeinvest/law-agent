import 'server-only';
import type { DbClient } from '@/db/client';

/**
 * Reads for several people at once. The database is a data centre away, so two hundred small queries one after the
 * other take far longer than one that names two hundred people. `perPerson` turns a query for many into a read for
 * one; the code that works out a month stays written for one person. Inside `together` the same read for different
 * people is collected and goes out as one query, anywhere else it runs at once.
 */
interface Batch {
  ids: Set<string>;
  rows: Promise<Map<string, unknown[]>>;
}
const collecting = new WeakMap<DbClient, Map<string, Batch>>();
let reads = 0;

/** `load` reads the rows of all ids, `idOf` tells whose a row is; `args` is everything else the query depends on. */
export function perPerson<T, A extends Array<string | number | boolean>>(load: (db: DbClient, ids: string[], ...args: A) => Promise<T[]>, idOf: (row: T) => string): (db: DbClient, id: string, ...args: A) => Promise<T[]> {
  const read = ++reads;
  return async (db, id, ...args) => {
    const open = collecting.get(db);
    if (!open) return load(db, [id], ...args);
    const key = JSON.stringify([read, args]);
    let batch = open.get(key);
    if (!batch) {
      const ids = new Set<string>();
      const rows = new Promise((go) => setImmediate(go)).then(async () => {
        open.delete(key); // whoever asks from now on starts the next one
        const found = new Map<string, T[]>();
        for (const row of await load(db, [...ids], ...args)) {
          const own = found.get(idOf(row));
          if (own) own.push(row);
          else found.set(idOf(row), [row]);
        }
        return found;
      });
      batch = { ids, rows };
      open.set(key, batch);
    }
    batch.ids.add(id);
    return ((await batch.rows).get(id) ?? []) as T[];
  };
}

/** Runs `fn` for every item side by side, `size` at a time, and collects their reads. Results keep the order of the items. */
export async function together<T, R>(db: DbClient, items: T[], fn: (db: DbClient, item: T) => Promise<R>, size = 100): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    const shared = Object.create(db) as DbClient;
    collecting.set(shared, new Map());
    out.push(...(await Promise.all(items.slice(i, i + size).map((item) => fn(shared, item)))));
  }
  return out;
}
