import 'server-only';
import { byName } from '@/domain/by-name';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { inTx } from './locks';

/** What an hour of some people costs the customer, without tax. Only for admins. */
export interface RateGroup {
  id: string;
  name: string;
  rate: number;
}
const MOST = 30;

export async function listRateGroups(db: DbClient, orgId: string): Promise<RateGroup[]> {
  const { rows } = await db.query<{ id: string; name: string; rate: string }>(`select id, name, rate from zt_rate_groups where org_id = $1 order by rate desc, lower(name)`, [orgId]);
  return rows.map((g) => ({ id: g.id, name: g.name, rate: Number(g.rate) })).sort((a, b) => b.rate - a.rate || byName(a, b));
}
/** The group of each person who has one. */
export async function groupsOf(db: DbClient, orgId: string): Promise<Map<string, RateGroup>> {
  const groups = new Map((await listRateGroups(db, orgId)).map((g) => [g.id, g]));
  if (!groups.size) return new Map();
  const { rows } = await db.query<{ id: string; rate_group_id: string }>(`select id, rate_group_id from zt_users where org_id = $1 and rate_group_id is not null`, [orgId]);
  return new Map(rows.flatMap((u) => ((g) => (g ? [[u.id, g] as const] : []))(groups.get(u.rate_group_id))));
}

/** Everybody who may work on projects, and those who have left but still stand on one with rates by group. */
export async function peopleForRates(db: DbClient, orgId: string): Promise<Array<{ id: string; name: string; active: boolean; groupId: string | null }>> {
  const { rows } = await db.query<{ id: string; name: string; active: boolean; rate_group_id: string | null }>(
    `select id, name, active and deleted_at is null as active, rate_group_id from zt_users u where org_id = $1 and ((active and deleted_at is null and role <> 'payroll')
       or exists (select 1 from zt_time_entries e join zt_projects p on p.id = e.project_id where e.user_id = u.id and e.deleted_at is null and p.by_group and p.active)) order by active desc, lower(name)`,
    [orgId],
  );
  return rows.sort((a, b) => Number(b.active) - Number(a.active) || byName(a, b)).map((u) => ({ id: u.id, name: u.name, active: u.active, groupId: u.rate_group_id }));
}

/** Only what was changed on the page; a new group comes with an id from there, so that people can be put into it at once. */
export const rateGroupsSchema = z.object({
  groups: z.array(z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(60), rate: z.number().min(0).max(9999) })).max(MOST),
  removed: z.array(z.string().uuid()).max(MOST),
  people: z.array(z.object({ id: z.string().uuid(), groupId: z.string().uuid().nullable() })).max(2000),
});

export async function saveRateGroups(db: DbClient, s: Session, actor: AuditActor, b: z.infer<typeof rateGroupsSchema>): Promise<void> {
  await inTx(db, async (c) => {
    await c.query(`select 1 from zt_orgs where id = $1 for update`, [s.org.id]);
    const before = await listRateGroups(c, s.org.id);
    const gone = new Set(b.removed);
    const after = [...before.filter((g) => !gone.has(g.id) && !b.groups.some((x) => x.id === g.id)), ...b.groups.filter((g) => !gone.has(g.id))];
    if (after.length > MOST) throw new ApiError(400, `Höchstens ${MOST} Gruppen.`);
    const names = after.map((g) => g.name.toLowerCase());
    const twice = b.groups.find((g) => names.filter((n) => n === g.name.toLowerCase()).length > 1);
    if (twice) throw new ApiError(409, `Zwei Gruppen heißen „${twice.name}“.`);
    await c.query(`delete from zt_rate_groups where org_id = $1 and id = any($2::uuid[])`, [s.org.id, b.removed]);
    const changed = b.groups.filter((g) => !gone.has(g.id) && !before.some((x) => x.id === g.id && x.name === g.name && x.rate === g.rate));
    // two that swap their names would be in each other's way
    for (const g of changed) await c.query(`update zt_rate_groups set name = id::text where org_id = $1 and id = $2`, [s.org.id, g.id]);
    for (const g of changed) {
      const { rows } = await c.query(`insert into zt_rate_groups (id, org_id, name, rate) values ($1,$2,$3,$4) on conflict (id) do update set name = excluded.name, rate = excluded.rate, updated_at = now() where zt_rate_groups.org_id = excluded.org_id returning id`, [g.id, s.org.id, g.name, g.rate]);
      if (!rows.length) throw new ApiError(404, 'Gruppe nicht gefunden.');
    }
    const known = new Set(after.map((g) => g.id));
    for (const p of b.people) {
      if (p.groupId && !known.has(p.groupId)) throw new ApiError(404, 'Diese Gruppe gibt es nicht mehr. Bitte die Seite neu laden.');
      const { rows } = await c.query(`update zt_users set rate_group_id = $3 where org_id = $1 and id = $2 returning id`, [s.org.id, p.id, p.groupId]);
      if (!rows.length) throw new ApiError(404, 'Person nicht gefunden.');
    }
    if (changed.length || b.removed.length || b.people.length) await audit(c, actor, s.org.id, 'rates.update', 'org', s.org.id, { groups: before }, { groups: await listRateGroups(c, s.org.id), people: b.people });
  });
}
