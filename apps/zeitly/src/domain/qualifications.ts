import type { ISODate } from './types';

export interface Qualification {
  id: string;
  name: string;
}
/** By person and qualification: the last day it is good for, null = without end. */
export type Held = Record<string, Record<string, ISODate | null>>;

/** What the person lacks of what is needed on this day. What has been deleted since is not needed any more. */
export function lacking(all: Qualification[], held: Held, userId: string, needs: string[], date: ISODate): Array<{ name: string; /** they had it until then */ until: ISODate | null }> {
  const own = held[userId] ?? {};
  return all
    .filter((q) => needs.includes(q.id) && !(q.id in own && (own[q.id] === null || own[q.id]! >= date)))
    .map((q) => ({ name: q.name, until: own[q.id] ?? null }));
}
