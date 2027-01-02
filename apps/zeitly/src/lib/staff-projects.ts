import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import type { OrgRow, UserRow } from './org';
import type { ProjectRow } from './repo';

/** Whether everybody may enter a new job to book on: in a workshop or a trade several come in every day. */
export const staffProjects = (org: Pick<OrgRow, 'settings'>): boolean => org.settings?.staffProjects === true;
/** What an hour costs on a new job, until the office says something else. */
export const usualRate = (org: Pick<OrgRow, 'settings'>): number | null => (typeof org.settings?.staffProjectRate === 'number' ? org.settings.staffProjectRate : null);
export const mayAddProject = (org: Pick<OrgRow, 'settings'>, user: Pick<UserRow, 'role'>): boolean => staffProjects(org) || hasRole(user, 'admin');

const oneLine = (max: number) => z.string().max(max * 2).transform((s) => s.trim().replace(/\s+/g, ' ')).pipe(z.string().max(max));
export const newProjectSchema = z.object({ name: oneLine(120).pipe(z.string().min(1, 'Bitte einen Namen oder eine Nummer eingeben.')), customer: oneLine(120).nullish() });

export interface Picked {
  id: string;
  code: string;
  name: string;
}
const CODE = 30;
export const NOT_ALLOWED = 'Neue Aufträge legt bei euch die Verwaltung an.';

/** The answer never names the price, it is for the office. Who enters one that is there already gets that one: two people often work on the same. */
export async function addProject(db: DbClient, org: OrgRow, actor: AuditActor, b: z.infer<typeof newProjectSchema>): Promise<{ project: Picked; known: boolean }> {
  const short = b.name.toUpperCase();
  for (let n = 1; n <= 50; n++) {
    const { rows: same } = await db.query<Picked & { active: boolean }>(`select id, code, name, active from zt_projects where org_id = $1 and (lower(name) = lower($2) or code = $3) order by active desc, lower(name) = lower($2) desc limit 1`, [org.id, b.name, short.length <= CODE ? short : '']);
    if (same[0] && !same[0].active) throw new ApiError(409, `„${same[0].name}“ ist schon abgeschlossen. Bitte wende dich an deine Führungskraft.`);
    if (same[0]) return { project: { id: same[0].id, code: same[0].code, name: same[0].name }, known: true };
    const code = n === 1 ? short.slice(0, CODE).trim() : `${short.slice(0, CODE - String(n).length - 1).trim()} ${n}`;
    const { rows } = await db.query<ProjectRow>(`insert into zt_projects (org_id, code, name, customer, hourly_rate, billable) values ($1,$2,$3,$4,$5,$6) on conflict (org_id, code) do nothing returning *`, [org.id, code, b.name, b.customer || null, usualRate(org), usualRate(org) !== null]);
    if (!rows[0]) continue; // the code belongs to another one, or somebody was faster
    await audit(db, actor, org.id, 'project.create', 'project', rows[0].id, null, rows[0]);
    return { project: { id: rows[0].id, code: rows[0].code, name: rows[0].name }, known: false };
  }
  throw new ApiError(409, 'Dieser Name ist schon oft vergeben. Bitte einen anderen wählen.');
}

/** What somebody has booked on in the last two weeks, the latest first. */
export async function recentProjects(db: DbClient, userId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(`select project_id as id from zt_time_entries where user_id = $1 and deleted_at is null and project_id is not null and date >= current_date - 14 group by 1 order by max(date) desc, max(start_at) desc nulls last limit 5`, [userId]);
  return rows.map((r) => r.id);
}

/** For a form that books at the same time. */
export async function projectFor(db: DbClient, org: OrgRow, user: UserRow, actor: AuditActor, b: z.infer<typeof newProjectSchema>): Promise<string> {
  if (!mayAddProject(org, user)) throw new ApiError(403, NOT_ALLOWED);
  return (await addProject(db, org, actor, b)).project.id;
}

export const unusedSchema = z.object({ days: z.number().int().min(14).max(730), dryRun: z.boolean().default(false), /** Those that somebody has looked at. */ ids: z.array(z.string().uuid()).max(2000).optional() });
export type UnusedProject = Picked & { customer: string | null; last: string | null };

/** Open projects that nobody has booked on for so many days and that nothing is planned for. What is paid by the month goes on without hours. */
export async function unusedProjects(db: DbClient, orgId: string, days: number, ids?: string[]): Promise<UnusedProject[]> {
  const { rows } = await db.query<UnusedProject>(
    `select p.id, p.code, p.name, p.customer, (select max(e.date)::text from zt_time_entries e where e.project_id = p.id and e.deleted_at is null) as last
       from zt_projects p
      where p.org_id = $1 and p.active and p.monthly_price is null and p.created_at < now() - make_interval(days => $2::int) and ($3::uuid[] is null or p.id = any($3))
        and not exists (select 1 from zt_time_entries e where e.project_id = p.id and e.deleted_at is null and e.date >= current_date - $2::int)
        and not exists (select 1 from zt_timers t where t.project_id = p.id)
        and not exists (select 1 from zt_shifts x where x.project_id = p.id and x.date >= current_date - $2::int)
        and not exists (select 1 from zt_shift_templates x where p.id in (x.project_id, x.second_project_id))
      order by last nulls first, p.code`,
    [orgId, days, ids ?? null],
  );
  return rows;
}

export async function closeUnused(db: Db, s: Session, actor: AuditActor, days: number, ids: string[]): Promise<number> {
  return db.tx(async (c) => {
    const found = await unusedProjects(c, s.org.id, days, ids);
    for (const p of found) {
      await c.query(`update zt_projects set active = false, updated_at = now() where id = $1`, [p.id]);
      await audit(c, actor, s.org.id, 'project.update', 'project', p.id, { active: true }, { active: false });
    }
    return found.length;
  });
}
