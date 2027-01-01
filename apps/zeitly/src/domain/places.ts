import { z } from 'zod';
import { tk, type Translate } from '@/i18n/core';
import type { EntryLocation } from './types';

/**
 * Where work is done. Three places exist everywhere; a company can add its own ones ("Werkstatt", "Filiale Graz").
 * A booking keeps the name of the place as it was called then, so old records never change with the settings.
 */
export const BUILT_IN_PLACES = ['office', 'remote', 'field'] as const;
const LABELS: Record<string, string> = { office: tk('Büro'), remote: tk('Telearbeit'), field: tk('Außendienst') };
const PREFIX = 'site:';
export const MAX_SITES = 20;
export const MAX_SITE_NAME = 40;

export const siteLocation = (name: string): EntryLocation => `site:${name}`;
/** Name of a place that the company added, null for the three that exist everywhere. */
export const siteName = (l: string): string | null => (l.startsWith(PREFIX) ? l.slice(PREFIX.length) : null);
export const placeLabel = (l: string): string => siteName(l) ?? LABELS[l] ?? l;
/** The place new companies start with. */
export const FIRST_SITE = tk('Betrieb');
/** In the language of the reader. Names that a company gave itself have no translation. */
export const placeText = (l: string, t: Translate): string => (siteName(l) === FIRST_SITE ? t(FIRST_SITE) : (siteName(l) ?? t(placeLabel(l))));
/** Places of the company count as on site. */
export const placeKind = (l: EntryLocation): (typeof BUILT_IN_PLACES)[number] => (l === 'remote' || l === 'field' ? l : 'office');

export const placeSchema = z.union([z.enum(BUILT_IN_PLACES), z.custom<`site:${string}`>((v) => typeof v === 'string' && v.startsWith(PREFIX) && v.length > PREFIX.length && v.length <= PREFIX.length + MAX_SITE_NAME)]);

export interface Places {
  /** In the order in which they are offered. */
  list: EntryLocation[];
  /** Chosen when nothing else is known. */
  standard: EntryLocation;
  /** Earlier names of places that still exist: [earlier, today]. */
  former: Array<[EntryLocation, EntryLocation]>;
  /** Places that belong to a department, by its id: work there counts for it. */
  departments?: Record<string, string>;
}
export const DEFAULT_PLACES: Places = { list: [...BUILT_IN_PLACES], standard: 'office', former: [] };
/** Of a company that registers. Not everybody works in an office: a kitchen, a shop or a workshop starts with a name that fits, and can be renamed. */
export const FIRST_PLACES: Places = { list: [siteLocation(FIRST_SITE), 'remote', 'field'], standard: siteLocation(FIRST_SITE), former: [] };
const stored = z.object({ list: z.array(placeSchema).min(1), standard: placeSchema, former: z.array(z.tuple([placeSchema, placeSchema])).default([]), departments: z.record(z.string()).optional() });

export function placesOf(settings: Record<string, unknown> | null | undefined): Places {
  const p = stored.safeParse(settings?.places);
  return p.success ? { ...p.data, standard: p.data.list.includes(p.data.standard) ? p.data.standard : p.data.list[0] } : DEFAULT_PLACES;
}

/** The place under its name of today; null when the company no longer has it. The three that exist everywhere always count, also when they are not offered. */
export function currentPlace(places: Places, l: EntryLocation): EntryLocation | null {
  if (siteName(l) === null || places.list.includes(l)) return l;
  return places.former.find(([name]) => name === l)?.[1] ?? null;
}

/** Whether a plan names the place of a shift: not the usual one, and not "field" where a project says at whose place that is. */
export const saysPlace = (l: string, project: boolean, usual: string): boolean => l !== usual && !(project && l === 'field');

/** Where a shift is: at the customer named by its project, with the place where that says more. */
export const whereOf = (l: string, project?: string | null, name: (l: string) => string = placeLabel): string => [project, !(project && l === 'field') && name(l)].filter(Boolean).join(' · ');

/** The department a place belongs to, also under an earlier name of the place. */
export const departmentAt = (places: Places, l: EntryLocation): string | null => places.departments?.[currentPlace(places, l) ?? l] ?? null;

/** The first of these that is still offered, otherwise the standard. */
export function usualPlace(places: Places, ...candidates: Array<EntryLocation | null | undefined>): EntryLocation {
  for (const c of candidates) {
    const l = c && currentPlace(places, c);
    if (l && places.list.includes(l)) return l;
  }
  return places.standard;
}

/** What to offer for a new booking. Telework and work outside are only suggested by the plan: they count differently in the exports. */
export function suggestedPlace(places: Places, planned: EntryLocation | null | undefined, workedAt: EntryLocation[]): EntryLocation {
  const last = placeKind(places.standard) === 'office' && places.list.some((l) => siteName(l) !== null) ? workedAt.find((l) => placeKind(l) === 'office') : null;
  return usualPlace(places, planned, last);
}

/** Earlier names after a change of the settings. A name in use again means the place that has it now. */
export function formerNames(before: Places, renamed: Array<{ from: EntryLocation; to: EntryLocation }>, list: EntryLocation[]): Places['former'] {
  const now = (l: EntryLocation) => renamed.find((r) => r.from === l)?.to ?? l;
  const all = new Map([...before.former.map(([name, l]) => [name, now(l)] as const), ...renamed.map((r) => [r.from, r.to] as const)]);
  return [...all].filter(([name, l]) => siteName(name) !== null && name !== l && list.includes(l) && !list.includes(name)).slice(-100);
}
