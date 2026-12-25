import 'server-only';
import type { DbClient } from '@/db/client';
import { holidayMap } from '@/domain/holidays';
import { addDays, isoWeekday, toISODate } from '@/domain/time';
import { env } from './env';
import { fmtDate } from './format';
import { mailTo } from './mail';
import { orgRules, type OrgRow, type UserRow } from './org';
import { SOON_DAYS } from './qualifications';
import { managersOf } from './team';
import { trialOf } from './trial';

interface Ending {
  user_id: string;
  qualification_id: string;
  name: string;
  valid_until: string;
}

/**
 * On the morning of a working day: what ends within the next weeks is told once, to the person and to whoever plans for
 * them. Until it is renewed or taken off the list it stays on the team page.
 */
export async function mailExpiring(db: DbClient): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs o where deleted_at is null and exists (select 1 from zt_user_qualifications h where h.org_id = o.id and h.valid_until is not null and h.told_until is distinct from h.valid_until)`);
  for (const org of orgs)
    // one company with a problem never stops the others
    await mailOrg(db, org, result).catch((e) => {
      console.warn('[reminders] qualifications skipped', org.id, e instanceof Error ? e.message : e);
      result.failed++;
    });
  return result;
}

async function mailOrg(db: DbClient, org: OrgRow, result: { sent: number; failed: number }): Promise<void> {
  if (trialOf(org)?.over) return;
  const today = toISODate(new Date(), org.time_zone);
  if (isoWeekday(today) > 5 || (holidayMap([Number(today.slice(0, 4))], orgRules(org).extraHolidays).get(today)?.factor ?? 0) >= 1) return;
  // taken before the mails go out: two runs send one
  const { rows } = await db.query<Ending>(
    `update zt_user_qualifications h set told_until = h.valid_until from zt_qualifications q, zt_users u
      where q.id = h.qualification_id and u.id = h.user_id and u.active and u.deleted_at is null and u.role <> 'payroll' and coalesce(u.employment->>'endDate', '9999') >= $2::text
        and h.org_id = $1 and h.valid_until between $2::date and $3::date and h.told_until is distinct from h.valid_until returning h.user_id, h.qualification_id, q.name, h.valid_until`,
    [org.id, today, addDays(today, SOON_DAYS)],
  );
  if (!rows.length) return;
  rows.sort((a, b) => a.valid_until.localeCompare(b.valid_until) || a.name.localeCompare(b.name, 'de'));
  const people = (await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = any($2::uuid[]) order by name`, [org.id, [...new Set(rows.map((r) => r.user_id))]])).rows;
  const send = async (to: string, subject: string, title: string, text: string) => {
    const ok = await mailTo(org, to, subject, title, text, 'qualification_ending').catch(() => false);
    result[ok ? 'sent' : 'failed']++;
    if (env.resendApiKey) await new Promise((r) => setTimeout(r, 500)); // the provider takes about two a second
    return ok;
  };
  const told = new Set<string>();
  const leads = new Map<string, { lead: { email: string; name: string }; team: UserRow[] }>();
  for (const u of people) {
    const mine = rows.filter((r) => r.user_id === u.id);
    if (u.email && (await send(u.email, `${mine.length === 1 ? `${mine[0].name} läuft` : 'Qualifikationen laufen'} bald ab`, 'Bitte rechtzeitig verlängern', `Hallo ${u.name.split(' ')[0]},\n\nbald läuft bei dir ab:\n${mine.map((r) => `• ${r.name}: gültig bis ${fmtDate(r.valid_until)}`).join('\n')}\n\nNach dem letzten Tag kannst du für Schichten, die das brauchen, nicht mehr eingeteilt werden. Wenn du verlängert hast, gib bitte deiner Führungskraft Bescheid.\n\n${env.appUrl}/app/profil`))) told.add(u.id);
    for (const lead of await managersOf(db, u)) leads.set(lead.email, { lead, team: [...(leads.get(lead.email)?.team ?? []), u] });
  }
  for (const { lead, team } of leads.values()) {
    const list = rows.filter((r) => team.some((u) => u.id === r.user_id)).map((r) => `• ${team.find((u) => u.id === r.user_id)!.name}: ${r.name}, gültig bis ${fmtDate(r.valid_until)}`);
    if (await send(lead.email, 'Qualifikationen laufen bald ab', 'Qualifikationen laufen bald ab', `Hallo ${lead.name.split(' ')[0]},\n\nin deinem Team läuft bald ab:\n${list.join('\n')}\n\nNach dem letzten Tag kommen diese Personen für Schichten, die das brauchen, nicht mehr infrage. Neues Datum eintragen: ${env.appUrl}/admin/qualifikationen`)) for (const u of team) told.add(u.id);
  }
  // nobody has heard of it: the next morning tries again
  const lost = people.filter((u) => !told.has(u.id) && (u.email || [...leads.values()].some((l) => l.team.includes(u))));
  if (lost.length) await db.query(`update zt_user_qualifications set told_until = null where org_id = $1 and user_id = any($2::uuid[]) and qualification_id = any($3::uuid[])`, [org.id, lost.map((u) => u.id), [...new Set(rows.map((r) => r.qualification_id))]]);
}
