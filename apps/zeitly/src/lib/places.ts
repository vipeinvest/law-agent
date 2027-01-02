import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { allowancesOf } from '@/domain/allowances';
import { MAX_SITES, currentPlace, formerNames, placeLabel, placeSchema, placesOf, siteLocation, siteName, suggestedPlace, BUILT_IN_PLACES, MAX_SITE_NAME, type Places } from '@/domain/places';
import type { EntryLocation } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { inTx } from './locks';
import type { OrgRow } from './org';
import { plainName } from './signup';

export const placesSchema = z.object({
  list: z.array(placeSchema).min(1, 'Bitte mindestens einen Ort anbieten.').max(MAX_SITES + BUILT_IN_PLACES.length),
  standard: placeSchema,
  /** The list as it was when the form was opened. */
  known: z.array(placeSchema),
  /** Places that only got another name. */
  renamed: z.array(z.object({ from: placeSchema, to: placeSchema })).max(MAX_SITES).default([]),
  /** The departments of places, all of them; left out by a page from before: they stay. */
  departments: z.record(z.string().uuid()).optional(),
});

export const orgPlaces = (org: Pick<OrgRow, 'settings'>): Places => placesOf(org.settings);

/** A place that somebody chooses for a booking has to exist; `before` is what the booking says already. */
export function placeFor(org: Pick<OrgRow, 'settings'>, l: EntryLocation, before?: EntryLocation | null): EntryLocation {
  const found = l === before ? l : currentPlace(orgPlaces(org), l);
  if (!found) throw new ApiError(400, `Den Arbeitsort „${placeLabel(l)}“ gibt es nicht mehr. Bitte einen anderen wählen.`);
  return found;
}

/** The place for a clock that starts. It never fails: a start must not get lost because a place is gone. */
export function startPlace(org: Pick<OrgRow, 'settings'>, l: EntryLocation | null | undefined): EntryLocation {
  const places = orgPlaces(org);
  return (l && currentPlace(places, l)) || places.standard;
}

/** What to offer first: the place of today's shift, otherwise the last named place where the person worked. */
export async function placeToday(db: DbClient, org: OrgRow, userId: string, planned?: EntryLocation): Promise<EntryLocation> {
  const places = orgPlaces(org);
  const shift = planned && currentPlace(places, planned);
  if (shift && places.list.includes(shift)) return shift;
  if (!places.list.some((l) => siteName(l) !== null)) return places.standard;
  const { rows } = await db.query<{ location: EntryLocation }>(`select location from zt_time_entries where org_id = $1 and user_id = $2 and deleted_at is null and type = 'work' and location not in ('remote','field') order by date desc, start_at desc nulls last limit 1`, [org.id, userId]);
  return suggestedPlace(places, undefined, rows.map((r) => r.location));
}

/** Where each of these people was planned last, up to that day; left out: whoever had no shift at a place that is still offered. */
export async function lastPlaces(db: DbClient, org: OrgRow, userIds: string[], until: string): Promise<Record<string, EntryLocation>> {
  const places = orgPlaces(org);
  const { rows } = await db.query<{ user_id: string; location: EntryLocation }>(
    `select user_id, location from zt_shifts where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and not removed and date between $3::date - 120 and $3::date group by user_id, location order by max(date) desc, max(start_time) desc`,
    [org.id, userIds, until],
  );
  const out: Record<string, EntryLocation> = {};
  for (const r of rows) {
    const l = currentPlace(places, r.location);
    if (!out[r.user_id] && l && places.list.includes(l)) out[r.user_id] = l;
  }
  return out;
}

export async function savePlaces(db: DbClient, s: Session, actor: AuditActor, input: z.infer<typeof placesSchema>): Promise<Places> {
  const clean = (l: EntryLocation): EntryLocation => {
    const name = siteName(l);
    if (name === null) return l;
    // the name stands in mails to staff
    const ok = plainName(1, MAX_SITE_NAME).safeParse(name);
    if (!ok.success || ok.data.length > MAX_SITE_NAME) throw new ApiError(400, `„${name}“ geht als Name eines Ortes nicht. Bitte ohne Webadresse und Sonderzeichen wie < oder >.`);
    return siteLocation(ok.data);
  };
  const list = input.list.map(clean);
  const standard = clean(input.standard);
  const seen = new Set<string>();
  for (const l of list) {
    const key = placeLabel(l).toLocaleLowerCase('de');
    if (seen.has(key) || (siteName(l) !== null && BUILT_IN_PLACES.some((x) => placeLabel(x).toLocaleLowerCase('de') === key))) throw new ApiError(400, `Den Ort „${placeLabel(l)}“ gibt es schon.`);
    seen.add(key);
  }
  if (list.filter((l) => siteName(l) !== null).length > MAX_SITES) throw new ApiError(400, `Mehr als ${MAX_SITES} eigene Orte sind nicht möglich.`);
  if (!list.includes(standard)) throw new ApiError(400, 'Der vorausgewählte Ort muss angeboten werden.');
  return inTx(db, async (c) => {
    const { rows } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 for no key update`, [s.org.id]);
    const before = orgPlaces(rows[0]);
    if (JSON.stringify(before.list) !== JSON.stringify(input.known)) throw new ApiError(409, 'Die Arbeitsorte wurden inzwischen an anderer Stelle geändert. Bitte die Seite neu laden.');
    const renamed = input.renamed.map((r) => ({ from: r.from, to: clean(r.to) })).filter((r) => before.list.includes(r.from));
    const now = (l: string) => renamed.find((r) => r.from === l)?.to ?? l;
    const of = input.departments ?? Object.fromEntries(Object.entries(before.departments ?? {}).map(([l, id]) => [now(l), id]));
    const departments = Object.fromEntries(Object.entries(of).filter(([l]) => siteName(l) !== null && list.includes(l as EntryLocation)));
    const ids = new Set(Object.values(departments));
    const found = (await c.query<{ id: string }>(`select id from zt_departments where org_id = $1 and id = any($2::uuid[])`, [s.org.id, [...ids]])).rows.map((r) => r.id);
    if (input.departments && found.length < ids.size) throw new ApiError(400, 'Abteilung nicht gefunden.');
    const places: Places = { list, standard, former: formerNames(before, renamed, list), ...(found.length && { departments: Object.fromEntries(Object.entries(departments).filter(([, id]) => found.includes(id))) }) };
    // allowances for a place go along with it; else they would pass to a new one that takes the old name
    const allowances = allowancesOf(rows[0].settings).map((r) => ({ ...r, place: renamed.find((x) => x.from === r.place)?.to ?? r.place }));
    await c.query(`update zt_orgs set settings = settings || jsonb_build_object('places', $2::jsonb) || $3::jsonb, updated_at = now() where id = $1`, [s.org.id, JSON.stringify(places), JSON.stringify(allowances.length ? { allowances } : {})]);
    // Whatever still lies ahead goes along; bookings keep the name of their day. All names change in one step, so that two places can swap theirs.
    const names = JSON.stringify(renamed);
    const map = `jsonb_to_recordset($2::jsonb) as r("from" text, "to" text)`;
    if (renamed.length) {
      const moved = (col: string) => `jsonb_set(${col}, '{location}', to_jsonb(coalesce((select r."to" from ${map} where r."from" = ${col}->>'location'), ${col}->>'location')))`;
      // what people were asked is still about the same shift; before the shifts, as whoever swaps takes them in this order
      await c.query(`update zt_shift_swaps set give = ${moved('give')}, take = ${moved('take')} where org_id = $1 and (give->>'location' in (select r."from" from ${map}) or take->>'location' in (select r."from" from ${map}))`, [s.org.id, names]);
      for (const table of ['zt_tablets', 'zt_shift_templates', 'zt_timers']) await c.query(`update ${table} t set location = r."to" from ${map} where t.org_id = $1 and t.location = r."from"`, [s.org.id, names]);
      await c.query(`update zt_shift_templates t set second_location = r."to" from ${map} where t.org_id = $1 and t.second_location = r."from"`, [s.org.id, names]);
      // in one order, as whoever changes several shifts at once takes them
      await c.query(`select 1 from zt_shifts where org_id = $1 and (location in (select r."from" from ${map}) or published->>'location' in (select r."from" from ${map})) order by id for update`, [s.org.id, names]);
      await c.query(
        `update zt_shifts t set location = coalesce((select r."to" from ${map} where r."from" = t.location), t.location),
           published = case when t.published is null then null else jsonb_set(t.published, '{location}', to_jsonb(coalesce((select r."to" from ${map} where r."from" = t.published->>'location'), t.published->>'location'))) end
         where t.org_id = $1 and (t.location in (select r."from" from ${map}) or t.published->>'location' in (select r."from" from ${map}))`,
        [s.org.id, names],
      );
      await c.query(`update zt_shift_offers set offered = ${moved('offered')} where org_id = $1 and offered->>'location' in (select r."from" from ${map})`, [s.org.id, names]);
    }
    await audit(c, actor, s.org.id, 'org.places', 'org', s.org.id, before, places);
    return places;
  });
}
