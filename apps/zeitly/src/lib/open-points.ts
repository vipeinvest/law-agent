import 'server-only';
import type { DbClient } from '@/db/client';
import { contractOn } from '@/domain/contract';
import { missingDays, unplannedDays } from '@/domain/open-points';
import { contractIn } from '@/domain/stays';
import { monthRange, toISODate } from '@/domain/time';
import type { ISODate, PeriodSummary } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { maxClockMinutes } from './clock';
import { env } from './env';
import { fmtDate, fmtDateTime, fmtMonth } from './format';
import { type MailResult } from './mail';
import { hello, mailPerson } from './mail-person';
import { accountFrom, evaluateUserMonth, monthDue, monthKey, prevMonth, type EvaluatedPeriod } from './period';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { countEvent, tooMany, uncountEvent } from './rate-limit';
import { getTimer, isFrozenStatus, isLockedStatus, listOrgAbsences, type AbsenceRow, type TimerRow } from './repo';
import { assertCanManage } from './team';

type OpenRequest = Pick<AbsenceRow, 'user_id' | 'half_day' | 'date_from' | 'date_to'>;
/** Requests that nobody has decided yet, for `missingOf`: days off, and bookings that somebody reported as missing. */
export async function openRequests(db: DbClient, orgId: string, year: number, month: number): Promise<OpenRequest[]> {
  const { from, to } = monthRange(year, month);
  const { rows } = await db.query<OpenRequest>(`select user_id, false as half_day, date_from, date_to from zt_corrections where org_id = $1 and status = 'open' and action = 'entry_create' and date_from <= $3 and date_to >= $2`, [orgId, from, to]);
  return [...(await listOrgAbsences(db, orgId, from, to, 'requested')), ...rows];
}

/** Days of an unapproved month that still need a booking or an absence; not the day of a clock that still runs. */
export function missingOf(e: OfMonth, requests: OpenRequest[], clock?: Pick<TimerRow, 'started_at'> | null): ISODate[] {
  return isFrozenStatus(e.period?.status) ? [] : withoutTimes(e, requests, clock);
}

type OfMonth = Pick<EvaluatedPeriod, 'summary' | 'period' | 'user' | 'org' | 'employment'>;
/** The same for approved months too: days that were left without times when the month was approved. */
export function withoutTimes(e: OfMonth, requests: OpenRequest[] = [], clock?: Pick<TimerRow, 'started_at'> | null): ISODate[] {
  const own = requests.filter((r) => r.user_id === e.user.id && !r.half_day).map((r) => ({ from: r.date_from, to: r.date_to }));
  const tz = e.org.time_zone;
  const running = clock ? toISODate(clock.started_at, tz) : null;
  const first = accountFrom(e.employment, e.user.created_at);
  return missingDays(e.summary.days, toISODate(new Date(), tz), own).filter((d) => d >= first && d !== running);
}

type WithContract = Pick<EvaluatedPeriod, 'summary' | 'employment'>;
const unplanned = ({ summary, employment }: WithContract) =>
  unplannedDays(summary.days, (date) => ((c) => c.targetMode === 'plan' && c.weeklyMinutes > 0)(contractOn(employment, date)), summary.weeks);
/** Days worked in weeks without a roster. A single one is a shift taken on short notice and nothing to settle. */
export const workedUnplanned = (e: WithContract): ISODate[] => ((days) => (days.length > 1 ? days : []))(unplanned(e).filter((d) => d.workedMinutes > 0).map((d) => d.date));
/** Days of such weeks that are over and have nothing yet: nobody knows which of them were worked, so they are offered, not missed. */
export const blankUnplanned = (e: OfMonth & WithContract, requests: OpenRequest[] = []): ISODate[] =>
  isLockedStatus(e.period?.status) ? [] : unplanned(e).filter((d) => d.date < toISODate(new Date(), e.org.time_zone) && d.date >= accountFrom(e.employment, e.user.created_at) && d.date <= (e.employment.endDate ?? '9999') && !d.entries.length && !d.absenceType && !requests.some((r) => r.user_id === e.user.id && r.date_from <= d.date && r.date_to >= d.date)).map((d) => d.date);
export const unplannedText = (days: ISODate[]) => `${days.length} Tage ohne Dienstplan gearbeitet`;

export const isForgotten = (t: Pick<TimerRow, 'started_at' | 'type'>) => Date.now() - new Date(t.started_at).getTime() > maxClockMinutes(t.type) * 60_000;

const standsOut = (e: WithContract, missing: ISODate[]): string[] => {
  const { errorCount, warnCount } = e.summary;
  const n = (count: number, one: string, many: string) => (count ? [`${count} ${count === 1 ? one : many}`] : []);
  const free = workedUnplanned(e);
  return [...n(errorCount, 'Verstoß', 'Verstöße'), ...n(warnCount, 'Hinweis', 'Hinweise'), ...n(missing.length, 'Tag ohne Zeiten', 'Tage ohne Zeiten'), ...(free.length ? [unplannedText(free)] : [])];
};

/** Violations of a month one by one, as asked about before it is approved. */
export const problemsOf = (s: Pick<PeriodSummary, 'violations'>): string[] => s.violations.filter((v) => v.severity === 'error').map((v) => `${fmtDate(v.date, { weekday: true, year: false })}: ${v.message}`);

/** Why somebody should look at a month that nobody handed in; empty = nothing stands out. */
export function openReasons(e: Pick<EvaluatedPeriod, 'summary' | 'period' | 'employment'>, missing: ISODate[]): string[] {
  return [
    ...standsOut(e, missing),
    ...(e.period?.status === 'reopened' ? ['wieder geöffnet'] : []),
    // by the roster a month without shifts has no missing days: nobody knows whether something was forgotten
    ...(e.summary.days.some((d) => d.entries.length || d.absenceType) ? [] : ['keine Buchungen']),
  ];
}

/** Why somebody should look at a submitted month before it is approved; empty = nothing stands out. */
export function reviewReasons(e: EvaluatedPeriod, missing: ISODate[]): string[] {
  return [
    ...standsOut(e, missing),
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
    const open = months.filter(([y, m]) => {
      const key = `${user.id}:${monthKey(y, m)}`;
      const { from: first, to: last } = monthRange(y, m);
      const then = contractIn(emp, monthKey(y, m));
      const start = [accountFrom(then, user.created_at), user.created_at.slice(0, 10)].sort()[1];
      return !done.has(key) && (has.has(key) || (then.recordsTime !== false && user.role !== 'payroll' && start <= last && (then.endDate ?? (user.active ? '9999' : '')) >= first));
    });
    return open.length ? [{ user, months: open }] : [];
  });
}

/** At most one mail in this time about what is open, whoever sends it. */
export const REMIND = { max: 1, windowMinutes: 20 * 60 };
export const remindKey = (userId: string) => `remind:${userId}`;

export interface OpenMonth {
  year: number;
  month: number;
  missing: ISODate[];
  /** The month is over, has to be handed in and is not. */
  over: boolean;
}

/** What is open for this person in a month; null once it is handed in. */
export async function openMonth(db: DbClient, org: OrgRow, user: UserRow, year: number, month: number, clock: TimerRow | null): Promise<OpenMonth | null> {
  const e = await evaluateUserMonth(db, org, user, year, month, { balances: false });
  if (isLockedStatus(e.period?.status)) return null;
  const missing = missingOf(e, await openRequests(db, org.id, year, month), clock);
  return { year, month, missing, over: monthDue(e) && toISODate(new Date(), org.time_zone) > e.summary.to };
}

/** The mail that says what is open, in the name of `from`. */
export function mailOpenPoints(org: OrgRow, user: UserRow, months: OpenMonth[], forgotten: TimerRow | null, from: string): Promise<MailResult> {
  const missing = months.flatMap((m) => m.missing);
  const [first] = months;
  const link = `${env.appUrl}${forgotten || !first ? '/app' : `/app/monat?m=${monthKey(first.year, first.month)}`}`;
  return mailPerson(org, user, 'open_points', (t) => {
    const parts = [
      hello(user.name, t),
      forgotten && t('Deine Uhr läuft noch seit {time}. Bitte trag ein, wann du aufgehört hast.', { time: fmtDateTime(forgotten.started_at, org.time_zone) }),
      missing.length && `${missing.length === 1 ? t('An diesem Tag fehlen Zeiten oder eine Abwesenheit:') : t('An diesen Tagen fehlen Zeiten oder eine Abwesenheit:')}\n${missing.map((d) => fmtDate(d, { weekday: true }, t)).join('\n')}`,
      ...months.filter((m) => m.over).map((m) => t('Der Monat {month} ist noch nicht eingereicht.', { month: fmtMonth(m.year, m.month, t) })),
      link,
      `${t('Viele Grüße')}\n${from}`,
    ];
    return { subject: first ? t('Zeiterfassung {month}: bitte ergänzen', { month: fmtMonth(first.year, first.month, t) }) : t('Zeiterfassung: bitte ergänzen'), title: t('Bitte Zeiten ergänzen'), text: parts.filter(Boolean).join('\n\n') };
  });
}

/** A mail to one person about what is open in a month, when a manager asks for it. */
export async function remindPerson(db: DbClient, s: Session, actor: AuditActor, userId: string, year: number, month: number): Promise<void> {
  const user = await assertCanManage(db, s, userId);
  if (user.id === s.user.id) throw new ApiError(400, 'Das bist du selbst.');
  if (!user.active) throw new ApiError(400, 'Die Person ist deaktiviert und kann sich nicht anmelden.');
  if (!user.email) throw new ApiError(400, `Für ${user.name} ist keine E-Mail-Adresse hinterlegt. Bitte persönlich Bescheid geben.`);
  const clock = await getTimer(db, user.id);
  const open = await openMonth(db, s.org, user, year, month, clock);
  if (!open) throw new ApiError(409, 'Der Monat ist schon eingereicht.');
  const forgotten = clock && isForgotten(clock) ? clock : null;
  if (!open.missing.length && !forgotten && !open.over) throw new ApiError(400, 'Es ist nichts offen.');
  const key = remindKey(user.id);
  const wait = await countEvent(db, key, REMIND);
  if (wait) throw tooMany(`${user.name} wurde heute schon erinnert.`, wait);
  if (!(await mailOpenPoints(s.org, user, [open], forgotten, s.user.name)).ok) {
    await uncountEvent(db, [key]);
    throw new ApiError(502, 'Die E-Mail konnte nicht gesendet werden. Bitte später erneut versuchen.');
  }
  await audit(db, actor, s.org.id, 'period.remind', 'user', user.id, null, { year, month, missing: open.missing, clock: forgotten?.started_at ?? null });
}
