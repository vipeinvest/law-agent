import 'server-only';
import type { DbClient } from '@/db/client';
import { missingDays } from '@/domain/open-points';
import { monthRange, toISODate } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { maxClockMinutes } from './clock';
import { env } from './env';
import { fmtDate, fmtDateTime, fmtMonth } from './format';
import { escapeHtml, layout, sendMail } from './mail';
import { accountFrom, evaluateUserMonth, monthKey, prevMonth, type EvaluatedPeriod } from './period';
import { orgRules, userEmployment, type UserRow } from './org';
import { countEvent, tooMany, uncountEvent } from './rate-limit';
import { getTimer, isFrozenStatus, isLockedStatus, listOrgAbsences, type AbsenceRow, type TimerRow } from './repo';
import { assertCanManage } from './team';

/** Requests that nobody has decided yet, for `missingOf`. */
export function openRequests(db: DbClient, orgId: string, year: number, month: number): Promise<AbsenceRow[]> {
  const { from, to } = monthRange(year, month);
  return listOrgAbsences(db, orgId, from, to, 'requested');
}

/** Days of an unapproved month that still need a booking or an absence; not the day of a clock that still runs. */
export function missingOf(e: Pick<EvaluatedPeriod, 'summary' | 'period' | 'user' | 'org' | 'employment'>, requests: AbsenceRow[], clock?: Pick<TimerRow, 'started_at'> | null): ISODate[] {
  if (isFrozenStatus(e.period?.status)) return [];
  const own = requests.filter((r) => r.user_id === e.user.id && !r.half_day).map((r) => ({ from: r.date_from, to: r.date_to }));
  const tz = e.org.time_zone;
  const running = clock ? toISODate(clock.started_at, tz) : null;
  const first = accountFrom(e.employment, e.user.created_at);
  return missingDays(e.summary.days, toISODate(new Date(), tz), own).filter((d) => d >= first && d !== running);
}

export const isForgotten = (t: Pick<TimerRow, 'started_at' | 'type'>) => Date.now() - new Date(t.started_at).getTime() > maxClockMinutes(t.type) * 60_000;

/** Why somebody should look at a submitted month before it is approved; empty = nothing stands out. */
export function reviewReasons(e: EvaluatedPeriod, missing: ISODate[]): string[] {
  const { errorCount, warnCount } = e.summary;
  const n = (count: number, one: string, many: string) => (count ? [`${count} ${count === 1 ? one : many}`] : []);
  return [
    ...n(errorCount, 'Verstoß', 'Verstöße'),
    ...n(warnCount, 'Hinweis', 'Hinweise'),
    ...n(missing.length, 'Tag ohne Zeiten', 'Tage ohne Zeiten'),
    ...(e.period?.employee_note ? ['Anmerkung'] : []),
    ...(e.submission?.by === 'employee' ? [] : ['nicht selbst eingereicht']),
    ...(e.changedAfterSubmission || e.recalculatedAfterSubmission ? ['seit der Bestätigung geändert'] : []),
  ];
}

/** Months before the previous one that nobody has handed in, at most a year back; without calculating them. */
export async function olderOpenMonths(db: DbClient, s: Session, users: UserRow[], year: number, month: number): Promise<Array<{ user: UserRow; months: Array<[number, number]> }>> {
  const months: Array<[number, number]> = [];
  for (let [y, m] = prevMonth(year, month); months.length < 12; [y, m] = prevMonth(y, m)) months.unshift([y, m]);
  const from = monthRange(...months[0]).from;
  const ids = users.map((u) => u.id);
  const { rows: closed } = await db.query<{ user_id: string; year: number; month: number }>(`select user_id, year, month from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and status in ('submitted','approved','exported')`, [s.org.id, ids]);
  const { rows: booked } = await db.query<{ user_id: string; month: string }>(`select distinct user_id, to_char(date, 'YYYY-MM') as month from zt_time_entries where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null and date between $3 and $4`, [s.org.id, ids, from, monthRange(...prevMonth(year, month)).to]);
  const done = new Set(closed.map((r) => `${r.user_id}:${monthKey(r.year, r.month)}`));
  const has = new Set(booked.map((r) => `${r.user_id}:${r.month}`));
  const rules = orgRules(s.org);
  return users.flatMap((user) => {
    const emp = userEmployment(user, rules);
    const start = [accountFrom(emp, user.created_at), user.created_at.slice(0, 10)].sort()[1];
    const open = months.filter(([y, m]) => {
      const key = `${user.id}:${monthKey(y, m)}`;
      const { from: first, to: last } = monthRange(y, m);
      return !done.has(key) && (has.has(key) || (emp.recordsTime !== false && user.role !== 'payroll' && start <= last && (emp.endDate ?? (user.active ? '9999' : '')) >= first));
    });
    return open.length ? [{ user, months: open }] : [];
  });
}

const REMIND = { max: 1, windowMinutes: 20 * 60 };

/** A mail to one person about what is open in a month; sent only when a manager asks for it, once a day at most. */
export async function remindPerson(db: DbClient, s: Session, actor: AuditActor, userId: string, year: number, month: number): Promise<void> {
  const user = await assertCanManage(db, s, userId);
  if (user.id === s.user.id) throw new ApiError(400, 'Das bist du selbst.');
  if (!user.active) throw new ApiError(400, 'Die Person ist deaktiviert und kann sich nicht anmelden.');
  if (!user.email) throw new ApiError(400, `Für ${user.name} ist keine E-Mail-Adresse hinterlegt. Bitte persönlich Bescheid geben.`);
  const e = await evaluateUserMonth(db, s.org, user, year, month);
  if (isLockedStatus(e.period?.status)) throw new ApiError(409, 'Der Monat ist schon eingereicht.');
  const clock = await getTimer(db, user.id);
  const missing = missingOf(e, await openRequests(db, s.org.id, year, month), clock);
  const forgotten = clock && isForgotten(clock) ? clock : null;
  const over = toISODate(new Date(), s.org.time_zone) > e.summary.to;
  if (!missing.length && !forgotten && !over) throw new ApiError(400, 'Es ist nichts offen.');
  const key = `remind:${user.id}`;
  const wait = await countEvent(db, key, REMIND);
  if (wait) throw tooMany(`${user.name} wurde heute schon erinnert.`, wait);
  const label = fmtMonth(year, month);
  const lines = [
    forgotten && `Deine Uhr läuft noch seit ${fmtDateTime(forgotten.started_at, s.org.time_zone)}. Bitte trag ein, wann du aufgehört hast.`,
    missing.length && `An ${missing.length === 1 ? 'diesem Tag' : 'diesen Tagen'} fehlen Zeiten oder eine Abwesenheit:\n${missing.map((d) => fmtDate(d, { weekday: true })).join('\n')}`,
    over && `Der Monat ${label} ist noch nicht eingereicht.`,
  ].filter(Boolean);
  const link = `${env.appUrl}${forgotten ? '/app' : `/app/monat?m=${monthKey(year, month)}`}`;
  const theme = s.org.theme as { appName?: string; primary?: string } | null;
  const name = theme?.appName || s.org.name;
  const text = `Hallo ${user.name.split(' ')[0]},\n\n${lines.join('\n\n')}\n\n${link}\n\nViele Grüße\n${s.user.name}`;
  const sent = await sendMail({ to: user.email, subject: `Zeiterfassung ${label}: bitte ergänzen`, text, html: layout('Bitte Zeiten ergänzen', `<pre style="white-space:pre-wrap;font:inherit">${escapeHtml(text)}</pre>`, { name, color: theme?.primary }), template: 'open_points', orgId: s.org.id });
  if (!sent.ok) {
    await uncountEvent(db, [key]);
    throw new ApiError(502, 'Die E-Mail konnte nicht gesendet werden. Bitte später erneut versuchen.');
  }
  await audit(db, actor, s.org.id, 'period.remind', 'user', user.id, null, { year, month, missing, clock: forgotten?.started_at ?? null });
}
