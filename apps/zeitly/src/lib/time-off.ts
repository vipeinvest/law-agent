import 'server-only';
import type { DbClient } from '@/db/client';
import { addDays, monthRange, weekStart } from '@/domain/time';
import type { PeriodSummary } from '@/domain/types';
import { absenceMinutes, balanceToDate } from '@/domain/workday';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { accountFrom, balanceAtStart, evaluateMonth, evaluateUserMonth, getTerms, nextMonth, plannedByDay } from './period';
import { getPeriod, isFrozenStatus, listAbsences, recordsTime, toAbsence } from './repo';
import { listPublishedShifts } from './repo-v2';

/** What somebody can still take as time off in lieu, in minutes. */
export interface TimeOffAccount {
  /** The account at the end of the day `asOf`: usually yesterday, the last of the month once that is approved, or the day before the account starts. */
  now: number;
  asOf: string;
  /** Time off after that, approved or asked for, and requests for days before. */
  ahead: number;
  /** What settling this month's overtime so far adds or takes at the end of the month. The running week can still bring more. */
  settled: number;
  left: number;
}

const settledOf = (s: PeriodSummary) => s.settlement?.balance ?? 0;

/** Null for people without a time account. */
export async function timeOffAccount(db: DbClient, org: OrgRow, user: UserRow, today: string): Promise<TimeOffAccount | null> {
  if (!recordsTime(user)) return null;
  const rules = orgRules(org);
  const employment = userEmployment(user, rules);
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const start = accountFrom(employment, user.created_at);
  const from = start > today ? start : today;
  const until = addDays(from, 400);
  const [{ summary, period }, absences, shifts] = await Promise.all([
    evaluateUserMonth(db, org, user, year, month),
    listAbsences(db, org.id, user.id, addDays(today, -400), addDays(until, 7)),
    listPublishedShifts(db, org.id, addDays(today, -7), addDays(until, 7), user.id),
  ]);
  const planned = plannedByDay(shifts, absences);
  const timeOff = (a: string, b: string, includeRequested = true) => (a > b ? 0 : absenceMinutes({ rules, employment, absences: absences.map(toAbsence), includeRequested, plannedMinutes: planned, from: a, to: b }).time_comp);
  const asked = await askedBefore(db, org, user, absences.filter((a) => a.status === 'requested' && a.type === 'time_comp' && a.date_from < today), start, today);

  if (period && isFrozenStatus(period.status)) {
    // an approved month does not know what an earlier one that was opened again brings; the start of the next one does
    const after = nextMonth(year, month);
    const [now, end] = [await balanceAtStart(db, org, user, ...after), monthRange(year, month).to];
    const next = monthRange(...after).from;
    const ahead = asked + timeOff(from > next ? from : next, until) + timeOff(from, end) - timeOff(from, end, false);
    return { now, asOf: end, ahead, settled: 0, left: now - ahead };
  }
  const now = balanceToDate(summary, today);
  // hours of today are not in the account yet, so what their overtime is paid with must not be taken from it either
  const early = !!summary.settlement && summary.days.some((d) => d.date >= today && d.workedMinutes > 0);
  const settled = settledOf(early ? await evaluateMonth(db, org, user, year, month, 0, await getTerms(db, period), { average: false, until: today }) : summary);
  const ahead = asked + timeOff(from, until);
  return { now, asOf: addDays(from, -1), ahead, settled, left: now + settled - ahead };
}

/** What granting requests for past days would take: nothing where the day already counts as not worked, a day off where a roster had nobody down. */
async function askedBefore(db: DbClient, org: OrgRow, user: UserRow, requests: Array<{ date_from: string; date_to: string }>, start: string, today: string): Promise<number> {
  const months = new Map<string, [number, number]>();
  // overtime of a week is settled in the month the week ends in
  const ends = requests.map((r) => addDays(weekStart(r.date_to < today ? r.date_to : addDays(today, -1)), 6)).filter((d) => d.slice(0, 7) <= today.slice(0, 7) && d >= start);
  for (const d of ends) months.set(d.slice(0, 7), [Number(d.slice(0, 4)), Number(d.slice(5, 7))]);
  for (const r of requests) for (let d = r.date_from > start ? r.date_from : start; d <= r.date_to && d < today; d = monthRange(...nextMonth(Number(d.slice(0, 4)), Number(d.slice(5, 7)))).from) months.set(d.slice(0, 7), [Number(d.slice(0, 4)), Number(d.slice(5, 7))]);
  let sum = 0;
  for (const [y, m] of months.values()) {
    const period = await getPeriod(db, org.id, user.id, y, m);
    if (period && isFrozenStatus(period.status)) continue; // cannot be granted any more
    const terms = await getTerms(db, period);
    const credit = async (requested: boolean) => {
      const s = await evaluateMonth(db, org, user, y, m, 0, terms, { average: false, until: today, requested });
      return balanceToDate(s, today) + settledOf(s);
    };
    sum += (await credit(false)) - (await credit(true));
  }
  return sum;
}
