import 'server-only';
import type { DbClient } from '@/db/client';
import { ApiError } from './api';
import type { OrgRow } from './org';

/**
 * Trial of a company that registered itself. Companies without an end date have no limit. It lasts to the 10th of the
 * next month at least: closing the first month and sending it to payroll is what somebody wants to have tried.
 */
export const TRIAL = { days: 30, untilDay: 10, people: 50, mailsPerDay: 100, outsideMailsPerDay: 10, warnDays: 10 };

const tenthOf = (month: string) => `((date_trunc('month', ${month}) + interval '${TRIAL.untilDay} days' - interval '1 minute') at time zone 'Europe/Vienna')`;
/** SQL for the end of a trial that begins at `at`; one that would end while the last month is being closed goes on to the 10th as well. */
export const trialEnd = (at = 'now()') => {
  const local = `(${at} at time zone 'Europe/Vienna')`;
  return `greatest(${at} + interval '${TRIAL.days} days', ${tenthOf(`${local} + interval '1 month'`)}, ${tenthOf(`${local} + interval '${TRIAL.days} days'`)})`;
};

export interface Trial {
  endsAt: string;
  over: boolean;
  daysLeft: number;
}
export function trialOf(org: Pick<OrgRow, 'trial_ends_at'>): Trial | null {
  if (!org.trial_ends_at) return null;
  const left = new Date(org.trial_ends_at).getTime() - Date.now();
  return { endsAt: org.trial_ends_at, over: left <= 0, daysLeft: Math.max(0, Math.ceil(left / 86_400_000)) };
}

/** After the trial everything stays readable and can be exported; changes wait for the contract. */
export const trialOver = () => new ApiError(402, 'Die Testphase ist zu Ende. Ansehen und Exportieren geht weiter, neue Einträge sind gesperrt.', { code: 'trial_over' });

/** Whoever only fetches the payroll takes no place. */
export async function assertRoom(db: DbClient, org: OrgRow, adding: number): Promise<void> {
  if (!org.trial_ends_at || adding < 1) return;
  await db.query(`select id from zt_orgs where id = $1 for update`, [org.id]); // inside a transaction: two at the same time count each other
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from zt_users where org_id = $1 and role <> 'payroll' and active and deleted_at is null`, [org.id]);
  if (rows[0].n + adding > TRIAL.people) throw new ApiError(403, `In der Testphase sind bis zu ${TRIAL.people} Personen möglich, ${rows[0].n} sind schon angelegt. Schreib uns, wenn du mehr brauchst.`);
}
