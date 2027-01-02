import 'server-only';
import type { DbClient } from '@/db/client';
import { contractOn } from '@/domain/contract';
import { holidayMap } from '@/domain/holidays';
import { isoWeekday, toISODate, weekStart } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { dailyTargetMinutes, isEmployed } from '@/domain/workday';
import { audit } from './audit';
import { env } from './env';
import { isForgotten, mailOpenPoints, openMonth, REMIND, remindKey, type OpenMonth } from './open-points';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { prevMonth } from './period';
import { clearEvents, countEvent, limitReached } from './rate-limit';
import { getTimer, listOrgAbsences, listUsers, recordsTime } from './repo';
import { listPublishedShifts } from './repo-v2';
import { trialOf } from './trial';

/** Chosen by the company in its settings; without that only managers send reminders, one by one. */
export const remindsByItself = (org: Pick<OrgRow, 'settings'>): boolean => org.settings?.autoRemind === true;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Every morning: whoever starts into a new week or month and still has something open from before gets one mail about
 * it. Nobody hears from the app on a day off; they get it on the first day they are back.
 */
export async function remindAll(db: DbClient): Promise<{ sent: number; failed: number }> {
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs where deleted_at is null and settings->'autoRemind' = 'true'::jsonb`);
  const result = { sent: 0, failed: 0 };
  // one company or person with a problem never stops the others
  const skipped = (what: string, id: string) => (e: unknown) => {
    console.warn(`[reminders] ${what} skipped`, id, e instanceof Error ? e.message : e);
    result.failed++;
  };
  for (const org of orgs) await remindOrg(db, org, result, skipped).catch(skipped('company', org.id));
  return result;
}

async function remindOrg(db: DbClient, org: OrgRow, result: { sent: number; failed: number }, skipped: (what: string, id: string) => (e: unknown) => void): Promise<void> {
  if (trialOf(org)?.over) return;
  const today = toISODate(new Date(), org.time_zone);
  const holiday = holidayMap([Number(today.slice(0, 4))], orgRules(org).extraHolidays).get(today);
  if ((holiday?.factor ?? 0) >= 1) return;
  const away = new Set((await listOrgAbsences(db, org.id, today, today, 'approved')).filter((a) => !a.half_day).map((a) => a.user_id));
  for (const user of await listUsers(db, org.id)) {
    if (away.has(user.id)) continue;
    const outcome = await remindOne(db, org, user, today).catch(skipped('person', user.id));
    if (outcome) result[outcome]++;
    if (outcome && env.resendApiKey) await wait(500); // the provider takes about two a second
  }
}

/** By the roster for whoever works by it, else by the contract. */
async function worksOn(db: DbClient, org: OrgRow, user: UserRow, day: ISODate): Promise<boolean> {
  const emp = contractOn(userEmployment(user, orgRules(org)), day);
  if (!isEmployed(emp, day)) return false;
  // nobody owes hours with a free contract, only the shifts that were agreed
  if (emp.freelance && emp.targetMode !== 'plan') return false;
  if (emp.targetMode === 'plan') return (await listPublishedShifts(db, org.id, day, day, user.id)).length > 0;
  return dailyTargetMinutes(emp, isoWeekday(day)) > 0;
}

async function remindOne(db: DbClient, org: OrgRow, user: UserRow, today: ISODate): Promise<'sent' | 'failed' | null> {
  if (!user.email || !user.active || user.role === 'payroll' || !recordsTime(user)) return null;
  if (!user.invited_at && !user.last_login_at) return null; // does not know the app yet
  if (!(await worksOn(db, org, user, today))) return null;
  // what was open when the week or the month began; whatever comes up later has time until the next one
  const since = [weekStart(today), `${today.slice(0, 7)}-01`].sort()[1];
  const once = `autoremind:${user.id}:${since}`;
  // taken before anything else, also when nothing is open: only the first working day counts, and two runs send one mail
  if ((await limitReached(db, once, REMIND)) || (await countEvent(db, once, { max: 1, windowMinutes: 8 * 24 * 60 }))) return null;
  let claimed = [once];
  try {
    const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
    const clock = await getTimer(db, user.id);
    const forgotten = clock && isForgotten(clock) ? clock : null;
    const months: OpenMonth[] = [];
    for (const [y, m] of [prevMonth(year, month), [year, month]] as Array<[number, number]>) {
      const open = await openMonth(db, org, user, y, m, clock);
      const missing = open?.missing.filter((d) => d < since) ?? [];
      if (open && (missing.length || open.over)) months.push({ ...open, missing });
    }
    if (!months.length && !forgotten) return null;
    if (await countEvent(db, remindKey(user.id), REMIND)) return null; // somebody has just reminded them
    claimed = [once, remindKey(user.id)];
    if (!(await mailOpenPoints(org, user, months, forgotten, org.name)).ok) {
      await clearEvents(db, claimed); // the next working day tries again
      return 'failed';
    }
    claimed = [];
    await audit(db, { id: null, email: 'system', ip: null }, org.id, 'period.auto_remind', 'user', user.id, null, { months: months.map((m) => `${m.year}-${String(m.month).padStart(2, '0')}`), missing: months.flatMap((m) => m.missing), clock: forgotten?.started_at ?? null });
    return 'sent';
  } catch (e) {
    if (claimed.length) await clearEvents(db, claimed);
    throw e;
  }
}
