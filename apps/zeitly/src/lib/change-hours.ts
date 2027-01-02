import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { averagingWeek } from '@/domain/averaging';
import { agreedOn, AVERAGING, changeFrom, contractOn, describeContract, replacedBy, vacationFor, weekDaysOf, weekKey } from '@/domain/contract';
import { usualDayHours, type DayHours } from '@/domain/day-hours';
import { isoDate } from '@/domain/fields';
import { addDays, isoWeekday, toISODate, weekStart } from '@/domain/time';
import type { Employment, ISODate, TwoWeeks } from '@/domain/types';
import type { Translate } from '@/i18n/core';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { assertDayHours, twoWeeksSchema } from './employment-schema';
import { env } from './env';
import { fmtDate, fmtH, WEEKDAYS_SHORT } from './format';
import { inTx, lockUsers } from './locks';
import { hello, mailPerson } from './mail-person';
import { orgRules, userEmployment, type UserRow } from './org';
import { forLog } from './own-details';
import { listUsers } from './repo';

export const changeHoursSchema = z.object({
  /** First day of the new hours. */
  from: isoDate,
  /** The week they all have now, see weekKey. */
  week: z.string().max(400),
  ids: z.array(z.string().uuid()).min(1).max(400),
  weeklyMinutes: z.number().int().min(1).max(3600),
  workDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).refine((d) => new Set(d).size === d.length),
  dayHours: z.record(z.string(), z.number().int().min(1).max(720)).nullable(),
  /** Two weeks in turn instead. */
  weeks: twoWeeksSchema.optional(),
  /** Longest normal week while hours are averaged (§ 4 Abs 6 AZG); null ends that, without it stays as it is. */
  averaging: z.number().int().min(AVERAGING.min).max(AVERAGING.max).nullable().optional(),
  tell: z.boolean(),
});

export interface WeekGroup {
  week: string;
  text: string;
  weeklyMinutes: number;
  workDays: number[];
  dayHours: DayHours | null;
  weeks: TwoWeeks | null;
  averaging: number | null;
  /** With two weeks in turn, what the week of that day is: others may have the same ones the other way round. */
  now: string | null;
  /** Working days a week on average. */
  days: number;
  byRoster: boolean;
  /** The company has other hours for the days of this week: what new people get. */
  usual: DayHours | null;
  /** `why`: cannot be changed here; `alone`: but on their own page; `ownLimits`: flexitime or readiness, which cannot be averaged. */
  people: Array<{ id: string; name: string; vacation: number; why: string | null; alone: boolean; ownLimits: boolean }>;
}

/** The first day that can be chosen: months before are closed or about to be. */
export const firstDay = (today: ISODate): ISODate => `${today.slice(0, 7)}-01`;

/** Contracts of owners are for owners. */
const forOwners = (s: Session, u: UserRow) => u.role === 'owner' && s.user.role !== 'owner';
/** Why the hours of somebody cannot be changed together with others. */
export function whyNot(s: Session, u: UserRow, emp: Employment, from: ISODate, closed: Set<string>): string | null {
  if (forOwners(s, u)) return 'nur durch Inhaber:innen';
  const later = replacedBy(emp, addDays(from, 1))[0];
  if (later) return `hat schon einen anderen Vertrag ab ${fmtDate(later)}`;
  return closed.has(u.id) ? 'Monat schon eingereicht oder freigegeben' : null;
}

export async function closedFrom(db: DbClient, orgId: string, from: ISODate): Promise<Set<string>> {
  const { rows } = await db.query<{ user_id: string }>(`select distinct user_id from zt_periods where org_id = $1 and status in ('submitted','approved','exported') and year * 12 + month >= $2`, [orgId, Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7))]);
  return new Set(rows.map((r) => r.user_id));
}

/** Everybody who records time on that day, by the week they work then; the biggest group first. */
export async function weekGroups(db: DbClient, s: Session, from: ISODate): Promise<WeekGroup[]> {
  const rules = orgRules(s.org);
  const closed = await closedFrom(db, s.org.id, from);
  const groups = new Map<string, WeekGroup>();
  for (const u of await listUsers(db, s.org.id)) {
    const emp = userEmployment(u, rules);
    if (u.role === 'payroll' || emp.recordsTime === false || (emp.endDate && emp.endDate < from)) continue;
    const now = agreedOn(emp, from);
    const week = weekKey(now);
    const byRoster = now.targetMode === 'plan';
    if (!groups.has(week)) {
      const usual = now.weeks ? undefined : usualDayHours(rules, now);
      groups.set(week, {
        week,
        text: describeContract({ ...now, gleitzeit: false, allIn: false }),
        weeklyMinutes: now.weeklyMinutes,
        workDays: [...now.workDays].sort(),
        dayHours: byRoster ? null : (now.dailyPattern ?? null),
        weeks: byRoster ? null : (now.weeks ?? null),
        averaging: now.averagingWeekMinutes ?? null,
        now: !byRoster && now.weeks ? `Woche ab ${fmtDate(weekStart(from))}: ${fmtH(contractOn(emp, from).weeklyMinutes)}` : null,
        days: weekDaysOf(now),
        byRoster,
        usual: usual && weekKey({ ...now, dailyPattern: usual }) !== week ? usual : null,
        people: [],
      });
    }
    groups.get(week)!.people.push({ id: u.id, name: u.name, vacation: now.vacationDaysPerYear, why: whyNot(s, u, emp, from, closed), alone: !forOwners(s, u), ownLimits: !!(now.gleitzeit || now.readinessWeekMinutes) });
  }
  return [...groups.values()].sort((a, b) => b.people.length - a.people.length || b.weeklyMinutes - a.weeklyMinutes);
}

/** What somebody with two weeks in turn works in the week of a day, from that day on. */
function weekOf(emp: Employment, day: ISODate, t: Translate): { date: string; days: string } {
  const c = contractOn({ ...emp, earlier: undefined }, day);
  const rest = c.workDays.filter((d) => d >= isoWeekday(day));
  return { date: fmtDate(day, {}, t), days: rest.map((d) => `${t(WEEKDAYS_SHORT[d - 1])} ${fmtH(c.dailyPattern![d]!)}`).join(', ') || '–' };
}

/** New hours for several people from a day on. All of them or nobody; what was agreed with each besides the hours stays. */
export async function changeHours(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof changeHoursSchema>): Promise<{ changed: number; notTold: string[] }> {
  const today = toISODate(new Date(), s.org.time_zone);
  if (b.from < firstDay(today) || b.from > addDays(today, 730)) throw new ApiError(400, 'Der Tag muss im laufenden Monat oder in den nächsten zwei Jahren liegen.');
  const rules = orgRules(s.org);
  const ids = [...new Set(b.ids)];
  const workDays = [...b.workDays].sort();
  const people = await inTx(db, async (c) => {
    await lockUsers(c, ids);
    const { rows } = await c.query<UserRow>(`select * from zt_users where org_id = $1 and id = any($2::uuid[]) and active and deleted_at is null order by name for update`, [s.org.id, ids]);
    if (rows.length < ids.length) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
    const closed = await closedFrom(c, s.org.id, b.from);
    const out: Array<{ user: UserRow; was: Employment; now: Employment }> = [];
    for (const u of rows) {
      const emp = userEmployment(u, rules);
      const was = agreedOn(emp, b.from);
      if (weekKey(was) !== b.week || u.role === 'payroll' || emp.recordsTime === false) throw new ApiError(409, `Der Vertrag von ${u.name} wurde inzwischen geändert. Bitte die Seite neu laden.`);
      const why = whyNot(s, u, emp, b.from, closed);
      if (why) throw new ApiError(409, `${u.name}: ${why}.${forOwners(s, u) ? '' : ' Bitte auf der Seite der Person ändern.'}`);
      if (b.averaging && (was.gleitzeit || was.readinessWeekMinutes)) throw new ApiError(409, `${u.name}: hat Gleitzeit oder Arbeitsbereitschaft, dazu passt keine Durchrechnung. Bitte ohne diese Person ändern.`);
      const now: Employment = { ...emp, averagingWeekMinutes: b.averaging === undefined ? was.averagingWeekMinutes : (b.averaging ?? undefined), weeklyMinutes: b.weeklyMinutes, workDays, dailyPattern: was.targetMode === 'plan' ? undefined : (b.dayHours ?? undefined), weeks: b.weeks, vacationDaysPerYear: vacationFor(was.vacationDaysPerYear, weekDaysOf(was), weekDaysOf({ workDays, weeks: b.weeks })) };
      assertDayHours(now);
      if (weekKey(now) === b.week) throw new ApiError(400, 'Die neue Arbeitszeit ist gleich wie die bisherige.');
      const { splitRest: _, ...employment } = changeFrom(emp, now, b.from); // that comes from the department
      const saved = await c.query<UserRow>(`update zt_users set employment = $3, updated_at = now() where org_id = $1 and id = $2 returning *`, [s.org.id, u.id, JSON.stringify(employment)]);
      await audit(c, actor, s.org.id, 'user.update', 'user', u.id, forLog(u), forLog(saved.rows[0]));
      out.push({ user: u, was, now });
    }
    return out;
  });
  // the vacation account goes by the contract of 1 January
  const nextYear = b.from.endsWith('-01-01') ? b.from : `${Number(b.from.slice(0, 4)) + 1}-01-01`;
  const notTold: string[] = [];
  for (const { user, was, now } of b.tell ? people : []) {
    if (user.id === s.user.id) continue;
    const sent = await mailPerson(
      s.org,
      user,
      'hours_change',
      (t) => ({
        subject: `${t('Deine neue Arbeitszeit')} – ${s.org.name}`,
        title: t('Deine neue Arbeitszeit'),
        text: [
          hello(user.name, t),
          [
            t('ab {date} gilt für dich eine neue Arbeitszeit:', { date: fmtDate(b.from, { weekday: true }, t) }),
            ...(now.targetMode === 'plan' ? [] : now.weeks ? [0, 7].map((n) => t('Woche ab {date}: {days}', weekOf(now, n ? addDays(weekStart(b.from), n) : b.from, t))) : workDays.map((d) => `${t(WEEKDAYS_SHORT[d - 1])}  ${fmtH(now.dailyPattern?.[d] ?? now.weeklyMinutes / workDays.length)}`)),
            ...(now.weeks ? [t('Danach geht es immer abwechselnd so weiter.')] : []),
            `${t('Wochenstunden')}: ${now.weeks ? t('{time} im Schnitt', { time: fmtH(now.weeklyMinutes) }) : fmtH(now.weeklyMinutes)}`,
            ...(averagingWeek(now) ? [`${t('Durchrechnung')}: ${t('Wochen bis {hours} sind normal, Plus und Minus gleichen sich am Zeitkonto aus', { hours: fmtH(averagingWeek(now)) })}`] : []),
            ...(now.vacationDaysPerYear !== was.vacationDaysPerYear ? [t('Urlaub im Jahr ab {date}: {n} Arbeitstage, das sind gleich viele Wochen wie bisher.', { date: fmtDate(nextYear, {}, t), n: String(now.vacationDaysPerYear).replace('.', ',') })] : []),
          ].join('\n'),
          t('Wenn du Fragen dazu hast, melde dich bitte direkt bei {name}.', { name: s.user.name }),
        ].join('\n\n'),
        button: t('Jetzt anmelden'),
      }),
      { link: `${env.appUrl}/app/woche?d=${b.from}`, replyTo: s.user.email ?? undefined },
    ).catch(() => ({ ok: false }));
    if (!sent.ok) notTold.push(user.name);
  }
  return { changed: people.length, notTold };
}
