import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { isoDate } from '@/domain/fields';
import type { Held, Qualification } from '@/domain/qualifications';
import { addDays, toISODate } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { inTx } from './locks';
import { visibleUsers } from './repo';

/** What people may do and until when. Shifts say what they need of it (`needs`); see also domain/qualifications.ts. */

export async function listQualifications(db: DbClient, orgId: string): Promise<Qualification[]> {
  return (await db.query<Qualification>(`select id, name from zt_qualifications where org_id = $1 order by lower(name)`, [orgId])).rows.sort(byName);
}

export async function heldBy(db: DbClient, orgId: string, userIds: string[]): Promise<Held> {
  const { rows } = await db.query<{ user_id: string; qualification_id: string; valid_until: string | null }>(`select user_id, qualification_id, valid_until from zt_user_qualifications where org_id = $1 and user_id = any($2::uuid[])`, [orgId, userIds]);
  const held: Held = {};
  for (const r of rows) (held[r.user_id] ??= {})[r.qualification_id] = r.valid_until;
  return held;
}

/** For the needs of a shift; an empty list means it needs nothing. */
export const needsSchema = z.array(z.string().uuid()).max(20);
/**
 * Which of these ids exist; until the transaction ends nobody deletes them. Call it before any shift is locked: whoever
 * deletes a qualification holds it first and then the shifts that need it. Without ids: all of the company.
 */
export async function lockQualifications(c: DbClient, orgId: string, ids?: string[]): Promise<Set<string>> {
  if (ids && !ids.length) return new Set();
  const { rows } = await c.query<{ id: string }>(`select id from zt_qualifications where org_id = $1 and ($2::uuid[] is null or id = any($2::uuid[])) order by id for key share`, [orgId, ids ?? null]);
  return new Set(rows.map((r) => r.id));
}
/** What to store for a shift: null = as it was. One that has been deleted since is left out where it stood already. */
export function needsOf(asked: string[] | undefined, known: Set<string>, had: string[] = []): string[] | null {
  if (!asked) return null;
  if (asked.some((id) => !known.has(id) && !had.includes(id))) throw new ApiError(409, 'Eine Qualifikation wurde gerade gelöscht. Bitte die Seite neu laden.');
  return [...new Set(asked)].filter((id) => known.has(id));
}
/** Ends what people were asked who lack what the shift needs by now. */
export const endUnqualifiedOffers = (c: DbClient, shiftId: string) =>
  c.query(
    `update zt_shift_offers o set status = 'withdrawn', answered_at = now() from zt_shifts sh
      where sh.id = $1 and o.shift_id = sh.id and o.status = 'open' and exists (
        select 1 from unnest(sh.needs) n where not exists (select 1 from zt_user_qualifications h where h.user_id = o.user_id and h.qualification_id = n and (h.valid_until is null or h.valid_until >= sh.date)))`,
    [shiftId],
  );

/** With an id only what is to change: a page opened earlier undoes nothing that was saved since. */
export const qualificationSchema = z
  .object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(60).optional(),
    set: z.array(z.object({ userId: z.string().uuid(), validUntil: isoDate.nullable() })).max(2000).default([]),
    unset: z.array(z.string().uuid()).max(2000).default([]),
  })
  .refine((d) => d.id || d.name, { message: 'Bitte einen Namen angeben.', path: ['name'] });

/** Managers keep the list for their own people; names that everybody uses are changed by admins. */
export async function saveQualification(db: Db, s: Session, actor: AuditActor, b: z.output<typeof qualificationSchema>): Promise<Qualification> {
  const taken = () => new ApiError(409, `Die Qualifikation „${b.name}“ gibt es schon.`);
  if (b.id && b.name && !hasRole(s.user, 'admin')) throw new ApiError(403, 'Den Namen kann nur ein Admin ändern.');
  const people = new Set((await visibleUsers(db, s.user, { includeInactive: true })).map((u) => u.id));
  if ([...b.set.map((x) => x.userId), ...b.unset].some((id) => !people.has(id))) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  return inTx(db, async (c) => {
    // whoever deletes it waits, and the other way round
    const before = b.id ? (await c.query<Qualification>(`select id, name from zt_qualifications where org_id = $1 and id = $2 for update`, [s.org.id, b.id])).rows[0] : null;
    if (b.id && !before) throw new ApiError(404, 'Diese Qualifikation gibt es nicht mehr.');
    let saved = before;
    if (!before) saved = (await c.query<Qualification>(`insert into zt_qualifications (org_id, name) values ($1,$2) on conflict (org_id, lower(name)) do nothing returning id, name`, [s.org.id, b.name])).rows[0];
    else if (b.name && b.name !== before.name) saved = (await c.query<Qualification>(`update zt_qualifications set name = $3, updated_at = now() where org_id = $1 and id = $2 returning id, name`, [s.org.id, b.id, b.name])).rows[0];
    if (!saved) throw taken();
    if (saved !== before) await audit(c, actor, s.org.id, before ? 'qualification.update' : 'qualification.create', 'qualification', saved.id, before, saved);
    const had = await heldBy(c, s.org.id, [...people]);
    const entry = (userId: string, until: string | null) => ({ user_id: userId, qualification: saved!.name, valid_until: until });
    for (const x of b.set) {
      const own = had[x.userId] ?? {};
      if (saved.id in own && own[saved.id] === x.validUntil) continue;
      await c.query(`insert into zt_user_qualifications (org_id, user_id, qualification_id, valid_until) values ($1,$2,$3,$4) on conflict (user_id, qualification_id) do update set valid_until = excluded.valid_until`, [s.org.id, x.userId, saved.id, x.validUntil]);
      await audit(c, actor, s.org.id, 'qualification.set', 'qualification', saved.id, saved.id in own ? entry(x.userId, own[saved.id]) : null, entry(x.userId, x.validUntil));
    }
    for (const userId of b.unset) {
      const { rows } = await c.query<{ valid_until: string | null }>(`delete from zt_user_qualifications where org_id = $1 and user_id = $2 and qualification_id = $3 returning valid_until`, [s.org.id, userId, saved.id]);
      if (rows[0]) await audit(c, actor, s.org.id, 'qualification.unset', 'qualification', saved.id, entry(userId, rows[0].valid_until), null);
    }
    return saved;
  }).catch((e) => {
    throw e?.code === '23505' ? taken() : e; // also when two do it at the same time
  });
}

/** Shifts and templates that needed it need it no more. */
export async function removeQualification(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query<Qualification>(`delete from zt_qualifications where org_id = $1 and id = $2 returning id, name`, [s.org.id, id]);
    if (!rows[0]) return;
    // in the order everybody locks them
    await c.query(`select 1 from zt_shifts where org_id = $1 and $2::uuid = any(needs) order by id for update`, [s.org.id, id]);
    for (const table of ['zt_shifts', 'zt_shift_templates']) await c.query(`update ${table} set needs = array_remove(needs, $2::uuid) where org_id = $1 and $2::uuid = any(needs)`, [s.org.id, id]);
    await audit(c, actor, s.org.id, 'qualification.delete', 'qualification', id, rows[0], null);
  });
}

export const SOON_DAYS = 60;
export interface Expiring {
  userId: string;
  person: string;
  name: string;
  until: string;
}
/** Of the own people: what ends within the next weeks or has ended, and nobody has renewed or taken off the list. */
export async function expiringSoon(db: DbClient, s: Session, today = toISODate(new Date(), s.org.time_zone)): Promise<Expiring[]> {
  const people = (await visibleUsers(db, s.user)).filter((u) => u.role !== 'payroll');
  const { rows } = await db.query<Expiring>(
    `select h.user_id as "userId", u.name as person, q.name, h.valid_until as until from zt_user_qualifications h join zt_users u on u.id = h.user_id join zt_qualifications q on q.id = h.qualification_id
      where h.org_id = $1 and h.user_id = any($2::uuid[]) and h.valid_until <= $3 order by h.valid_until, u.name, q.name`,
    [s.org.id, people.map((u) => u.id), addDays(today, SOON_DAYS)],
  );
  return rows;
}
