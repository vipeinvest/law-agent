import 'server-only';
import type { DbClient } from '@/db/client';
import { holidayMap } from '@/domain/holidays';
import { addDays, eachDay, isoWeekday, toISODate } from '@/domain/time';
import { mailNotice } from './notices';
import { orgRules, type OrgRow, type UserRow } from './org';
import { countEvent } from './rate-limit';
import { listUsers } from './repo';
import { managersOf } from './team';
import { trialOf } from './trial';
import { oldVacation, tellOfVacation, type OldVacation } from './vacation-reminders';

/** Chosen by the company in its settings; without that managers remind people themselves. */
export const remindsOfVacation = (org: Pick<OrgRow, 'settings'>): boolean => org.settings?.autoVacation === true;

/** First days of the two rounds of a year. January stays free to put the vacation accounts in order. */
const ROUNDS = ['02-01', '10-01'];

/** The round that has begun: whoever was told on `since` or later is done with it. Before February there is none. */
function roundOf(org: OrgRow): { today: string; year: number; since: string | null } {
  const today = toISODate(new Date(), org.time_zone);
  const year = Number(today.slice(0, 4));
  const round = ROUNDS.filter((d) => `${year}-${d}` <= today).at(-1);
  // somebody may have written to them in January
  return { today, year, since: !round ? null : round === ROUNDS[0] ? `${year}-01-01` : `${year}-${round}` };
}
const settled = (org: OrgRow, p: OldVacation, since: string | null) => p.told && (!since || toISODate(new Date(p.last!.at), org.time_zone) >= since);

/**
 * Whether the app leaves somebody to the managers: they would have too few working days left for it, some of the days may
 * have lapsed already, or the app does not reach them. A letter by itself would be wrong or useless there.
 */
function needsManager(p: OldVacation, today: string): boolean {
  // where a roster decides on the days of work, there are hardly more of them than days from Monday to Friday
  const left = p.workdays ?? [...eachDay(addDays(today, 1), `${today.slice(0, 4)}-12-31`)].filter((d) => isoWeekday(d) <= 5).length;
  return !p.reachable || p.lapsed > 0 || left < p.old;
}
/** Owners write to themselves by hand, and whoever was never invited does not know the app yet. */
const knows = (u: UserRow) => u.active && u.role !== 'owner' && (!u.email || !!u.invited_at || !!u.last_login_at);

/** Of these people, those whom the app tells by itself, now or with the next round of this year. */
export function toldByApp(org: OrgRow, people: UserRow[], old: OldVacation[]): Set<string> {
  if (!remindsOfVacation(org) || trialOf(org)?.over) return new Set();
  const { today } = roundOf(org);
  const known = new Set(people.filter(knows).map((u) => u.id));
  return new Set(old.filter((p) => known.has(p.id) && !needsManager(p, today)).map((p) => p.id));
}

/** Those a manager has to see to: not told yet, or not since October where the app writes by itself but not to them. */
export function leftToManagers(org: OrgRow, people: UserRow[], old: OldVacation[]): Set<string> {
  const byApp = toldByApp(org, people, old);
  const since = remindsOfVacation(org) ? roundOf(org).since : null;
  return new Set(old.filter((p) => !byApp.has(p.id) && !settled(org, p, since)).map((p) => p.id));
}

/** `unsent`: mails that did not go out; `failed`: companies where something went wrong. */
export interface AutoResult {
  told: number;
  unsent: number;
  failed: number;
}

/**
 * Every morning: asks people to take old vacation, once in February and, if days are still open, once in October, for
 * companies that switched it on. The first run after switching it on makes up for the round of that time.
 */
export async function remindOldVacation(db: DbClient): Promise<AutoResult> {
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where deleted_at is null and settings->'autoVacation' = 'true'::jsonb`);
  const result: AutoResult = { told: 0, unsent: 0, failed: 0 };
  for (const org of orgs) {
    try {
      await remindCompany(db, org, result);
    } catch (e) {
      console.warn('[vacation-auto] company skipped', org.id, e instanceof Error ? e.message : e);
      result.failed++;
    }
  }
  return result;
}

async function remindCompany(db: DbClient, org: OrgRow, result: AutoResult): Promise<void> {
  if (trialOf(org)?.over) return;
  const { today, year, since } = roundOf(org);
  if (!since || isoWeekday(today) > 5 || (holidayMap([year], orgRules(org).extraHolidays).get(today)?.factor ?? 0) >= 1) return;
  const due = (p: OldVacation) => !needsManager(p, today) && !settled(org, p, since);
  const people = (await listUsers(db, org.id)).filter(knows);
  const old = await oldVacation(db, { org }, people);
  const again = await mailsAgain(db, org, today, old.filter((p) => !due(p)));
  const ids = new Set(old.filter(due).map((p) => p.id));
  const { told, notices } = ids.size ? await tellOfVacation(db, org, null, { id: null, email: 'system', ip: null }, people.filter((u) => ids.has(u.id)), { wants: due }) : { told: [], notices: [] };
  result.told += told.length;
  const { rows } = await db.query<{ notice_id: string; user_id: string }>(`select notice_id, user_id from zt_notice_recipients where notice_id = any($1::uuid[])`, [[...notices, ...again]]);
  for (const r of rows) {
    // an answer goes to whoever decides on their vacation
    const [lead] = await managersOf(db, people.find((u) => u.id === r.user_id)!);
    result.unsent += await mailNotice(db, { org, user: { name: org.name, email: lead?.email ?? null } }, r.notice_id);
  }
}

/** A mail that did not go out is tried again for a week, if it still says what is true; the notice is in the app already. */
async function mailsAgain(db: DbClient, org: OrgRow, today: string, old: OldVacation[]): Promise<string[]> {
  const { rows } = await db.query<{ notice_id: string }>(
    `select r.notice_id from zt_notice_recipients r join zt_notices n on n.id = r.notice_id
      where n.org_id = $1 and n.id = any($2::uuid[]) and n.created_by is null and n.withdrawn_at is null and r.mail in ('failed','limit','open') and r.read_at is null
        and n.created_at between $3::timestamptz - interval '7 days' and $3::timestamptz - interval '12 hours'`,
    [org.id, old.filter((p) => p.last && p.last.days === p.old).map((p) => p.last!.id), new Date().toISOString()],
  );
  // while one is being sent it looks like one that failed: a second run on the same day keeps out
  if (!rows.length || (await countEvent(db, `vacation-again:${org.id}:${today}`, { max: 1, windowMinutes: 24 * 60 }))) return [];
  const ids = rows.map((r) => r.notice_id);
  await db.query(`update zt_notice_recipients set mail = 'open' where notice_id = any($1::uuid[]) and mail <> 'sent'`, [ids]);
  return ids;
}
