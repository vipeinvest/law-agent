import { byName } from '@/domain/by-name';
import { callName } from '@/domain/names';
import 'server-only';
import type { DbClient } from '@/db/client';
import { holidayMap } from '@/domain/holidays';
import { addDays, isoWeekday, toISODate } from '@/domain/time';
import { env } from './env';
import { fmtDate } from './format';
import { mailTo } from './mail';
import { hello, mailPerson } from './mail-person';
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

const DUE = `q.id = h.qualification_id and u.id = h.user_id and u.active and u.deleted_at is null and u.role <> 'payroll'
  and h.org_id = $1 and h.valid_until between $2::date and $3::date and h.told_until is distinct from h.valid_until
  and coalesce(u.employment->>'endDate', '9999') > h.valid_until::text`; // whoever has left by then need not renew it

/** Team by team, so that little is left over when the app stops in the middle of it. */
async function mailOrg(db: DbClient, org: OrgRow, result: { sent: number; failed: number }): Promise<void> {
  if (trialOf(org)?.over) return;
  const today = toISODate(new Date(), org.time_zone);
  if (isoWeekday(today) > 5 || (holidayMap([Number(today.slice(0, 4))], orgRules(org).extraHolidays).get(today)?.factor ?? 0) >= 1) return;
  const span = [org.id, today, addDays(today, SOON_DAYS)];
  const { rows: teams } = await db.query<{ manager_id: string | null }>(`select distinct u.manager_id from zt_user_qualifications h, zt_qualifications q, zt_users u where ${DUE}`, span);
  for (const { manager_id } of teams) {
    // taken before the mails go out: two runs send one
    const { rows } = await db.query<Ending>(`update zt_user_qualifications h set told_until = h.valid_until from zt_qualifications q, zt_users u where ${DUE} and u.manager_id is not distinct from $4::uuid returning h.user_id, h.qualification_id, q.name, h.valid_until`, [...span, manager_id]);
    const told = new Set<string>();
    try {
      await mailTeam(db, org, rows, told, result);
    } finally {
      // of these nobody has heard: the next morning tries again
      const lost = rows.filter((r) => !told.has(r.user_id));
      if (lost.length) await db.query(`update zt_user_qualifications h set told_until = null from unnest($1::uuid[], $2::uuid[]) as x(who, what) where h.user_id = x.who and h.qualification_id = x.what`, [lost.map((r) => r.user_id), lost.map((r) => r.qualification_id)]);
    }
  }
}

async function mailTeam(db: DbClient, org: OrgRow, rows: Ending[], told: Set<string>, result: { sent: number; failed: number }): Promise<void> {
  rows.sort((a, b) => a.valid_until.localeCompare(b.valid_until) || byName(a, b));
  const people = (await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = any($2::uuid[]) order by name`, [org.id, [...new Set(rows.map((r) => r.user_id))]])).rows;
  const send = async (mail: () => Promise<boolean>) => {
    const ok = await mail().catch(() => false);
    result[ok ? 'sent' : 'failed']++;
    if (env.resendApiKey) await new Promise((r) => setTimeout(r, 500)); // the provider takes about two a second
    return ok;
  };
  const leads = new Map<string, { lead: { email: string; name: string }; team: UserRow[] }>();
  for (const u of people) {
    const heads = await managersOf(db, u);
    if (!heads.length && !u.email) told.add(u.id); // there is nobody to tell
    for (const lead of heads) leads.set(lead.email, { lead, team: [...(leads.get(lead.email)?.team ?? []), u] });
  }
  for (const { lead, team } of leads.values()) {
    const list = rows.filter((r) => team.some((u) => u.id === r.user_id)).map((r) => `• ${team.find((u) => u.id === r.user_id)!.name}: ${r.name}, gültig bis ${fmtDate(r.valid_until)}`);
    if (await send(() => mailTo(org, lead.email, 'Qualifikationen laufen bald ab', 'Qualifikationen laufen bald ab', `Hallo ${callName(lead.name)},\n\nin deinem Team läuft bald ab:\n${list.join('\n')}\n\nNach dem letzten Tag kommen diese Personen für Schichten, die das brauchen, nicht mehr infrage. Neues Datum eintragen: ${env.appUrl}/admin/qualifikationen`, 'qualification_ending'))) for (const u of team) told.add(u.id);
  }
  for (const u of people) {
    const mine = rows.filter((r) => r.user_id === u.id);
    if (!u.email) continue;
    const ok = await send(() =>
      mailPerson(org, u, 'qualification_ending', (t) => ({
        subject: mine.length === 1 ? t('{name} läuft bald ab', { name: mine[0].name }) : t('Qualifikationen laufen bald ab'),
        title: t('Bitte rechtzeitig verlängern'),
        text: [hello(u.name, t), `${t('bald läuft bei dir ab:')}\n${mine.map((r) => `• ${r.name}: ${t('gültig bis {date}', { date: fmtDate(r.valid_until) })}`).join('\n')}`, t('Nach dem letzten Tag kannst du für Schichten, die das brauchen, nicht mehr eingeteilt werden. Wenn du verlängert hast, gib bitte deiner Führungskraft Bescheid.'), `${env.appUrl}/app/profil`].join('\n\n'),
      })).then((r) => r.ok),
    );
    if (ok) told.add(u.id);
  }
}
