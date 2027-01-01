import 'server-only';
import type { DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { monthRange } from '@/domain/time';
import { contractOn } from '@/domain/contract';
import { contractIn } from '@/domain/stays';
import { overtimeRulesFor } from '@/domain/settlement';
import type { Employment } from '@/domain/types';
import { vacationAtEnd, type VacationAtEnd } from '@/domain/vacation';
import { perPerson, together } from './batch';
import { fmtDate, fmtDays, fmtMonth, listOf } from './format';
import { balanceAtStart, ensureSnapshot, monthKey, nextMonth } from './period';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { getPeriod, isFrozenStatus } from './repo';
import { vacationYears } from './vacation';

/** What is still open when somebody leaves: vacation and time account, as payroll needs them for the last payslip. */
export interface Leaving {
  userId: string;
  name: string;
  pn: string;
  endDate: string;
  vacation: VacationAtEnd;
  /** Nobody has entered how many days were open when the account was created: `vacation` is no figure to pay out by. */
  unknown: boolean;
  /** Days of requests nobody has decided; not taken off. */
  requested: number;
  recordsTime: boolean;
  /** Time account after the last month, later corrections of closed months included; null until the last day has come and for people who record no time. */
  balanceMinutes: number | null;
  allIn: boolean;
  /** Overtime is settled every month: what was paid that way is taken off already. */
  settles: boolean;
  /** The last month is approved. */
  approved: boolean;
  /** Months that were approved with another last day of work, or are open and still go by it. */
  otherEnd: Array<{ year: number; month: number; open: boolean }>;
}

/** What the person who does the last payslip has to know about these figures. */
export function leavingNotes(l: Leaving): string[] {
  const v = l.vacation;
  const month = fmtMonth(Number(l.endDate.slice(0, 4)), Number(l.endDate.slice(5, 7)));
  return [
    l.otherEnd.length > 0 && `${listOf(l.otherEnd.map((m) => fmtMonth(m.year, m.month)))} ${l.otherEnd.length === 1 ? 'rechnet' : 'rechnen'} noch mit einem anderen letzten Arbeitstag. Bitte mit heutigem Vertrag wieder öffnen und neu freigeben, sonst stimmen Urlaub und Zeitkonto nicht.${l.otherEnd.some((m) => m.open) ? ' Was schon offen ist, dafür zuerst freigeben.' : ''}`,
    l.recordsTime && !l.approved && `Vorläufig: ${month} ist noch nicht freigegeben.`,
    l.unknown && 'Der Urlaubsstand ist nicht eingetragen: Was vor dem Start mit Fairhours offen war oder verbraucht wurde, fehlt hier. Bitte beim Urlaubskonto der Person nachtragen, dann steht der offene Urlaub fest.',
    !l.unknown && v.carryOver === null && !v.start && 'Der Resturlaub aus Vorjahren ist nicht eingetragen und fehlt hier.',
    l.requested > 0 && `${fmtDays(l.requested)} Urlaub ${l.requested === 1 || l.requested === 0.5 ? 'ist' : 'sind'} beantragt und noch nicht entschieden, also hier nicht abgezogen.`,
    v.check === 'contract' && `Der Vertrag wurde ${l.endDate.slice(0, 4)} geändert. Gerechnet ist mit dem Jahresanspruch, der am Beginn des Jahres galt. Bitte prüfen, ob der Anspruch umzurechnen ist.`,
    v.check === 'start' && v.start && `Der Stand vom ${fmtDate(v.start.date)} liegt im Eintrittsjahr. Gerechnet ist, dass er ${fmtDays(v.entitlement)} Anspruch für dieses Jahr enthält. Bitte prüfen, ob das stimmt.`,
    v.corrections < 0 && `Korrekturen von −${fmtDays(-v.corrections)} sind abgezogen. Den Anspruch für die Zeit nach dem Austritt braucht keine davon zu kürzen, das ist hier schon berücksichtigt.`,
    !l.unknown && v.over > 0 && `${fmtDays(v.over)} Urlaub mehr verbraucht, als bis zum Austritt anteilig ${v.over === 1 || v.over === 0.5 ? 'zusteht' : 'zustehen'}. Zurückzuzahlen ist das nur bei unberechtigtem vorzeitigem Austritt oder verschuldeter Entlassung (§ 10 UrlG).`,
    (l.balanceMinutes ?? 0) > 0 && (l.allIn ? 'All-in-Vertrag: Bitte prüfen, ob das Zeitguthaben mit dem Gehalt abgegolten ist.' : `${l.settles ? 'Überstunden, die Fairhours monatlich abgerechnet hat, sind schon abgezogen. Wurden davor welche ausbezahlt, diese bitte noch abziehen.' : 'Im Zeitguthaben stecken auch Überstunden, die schon ausbezahlt wurden; diese bitte abziehen.'} Für offene Normalstunden gebührt in der Regel ein Zuschlag von 50 % (§ 19e AZG).`),
  ].filter((x): x is string => !!x);
}

/** The month somebody leaves in, or null; also when the day belongs to an earlier job or the job never began. */
export function lastMonth(user: Pick<UserRow, 'employment'>): { year: number; month: number } | null {
  const end = user.employment?.endDate;
  return end && end >= (user.employment?.startDate ?? '') ? { year: Number(end.slice(0, 4)), month: Number(end.slice(5, 7)) } : null;
}

/** What a month was calculated with: up to which of its days somebody worked for the company. */
const endWithin = (endDate: string | null | undefined, year: number, month: number): string => {
  const { from, to } = monthRange(year, month);
  return !endDate || endDate > to ? to : endDate < from ? '' : endDate;
};

const endsOf = perPerson(
  (db, ids: string[], orgId: string) => db.query<{ id: string; user_id: string; year: number; month: number; frozen: boolean; stored: boolean; end_date: string | null }>(
    `select id, user_id, year, month, status in ('approved','exported') as frozen, case when status in ('approved','exported') then snapshot is not null else terms is not null end as stored,
       (case when status in ('approved','exported') then snapshot else terms end)->'employment'->>'endDate' as end_date
     from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and (status in ('approved','exported') or terms is not null) order by year, month`,
    [orgId, ids],
  ).then((r) => r.rows),
  (p) => p.user_id,
);
/** Months since the start of the job that go on with another last day of work: approved ones, and opened ones that kept their contract. */
async function monthsWithOtherEnd(db: DbClient, org: OrgRow, user: UserRow, emp: Employment): Promise<Leaving['otherEnd']> {
  const rows = (await endsOf(db, user.id, org.id)).filter((r) => ((m) => m >= (emp.startDate ?? '').slice(0, 7) && !(emp.former && m > emp.endDate!.slice(0, 7)))(monthKey(r.year, r.month)));
  // approved before months were stored whole: that happens now, with today's contract
  for (const r of rows) if (r.frozen && !r.stored) await ensureSnapshot(db, org, user, r.id);
  return rows.filter((r) => r.stored && endWithin(r.end_date, r.year, r.month) !== endWithin(emp.endDate, r.year, r.month)).map((r) => ({ year: r.year, month: r.month, open: !r.frozen }));
}

export async function leavingOf(db: DbClient, org: OrgRow, users: UserRow[], today: string): Promise<Leaving[]> {
  const rules = orgRules(org);
  const out: Leaving[] = [];
  // each person once at a time: two jobs may have ended in the same year
  const groups: Array<{ year: number; people: UserRow[] }> = [];
  for (const u of users) {
    const last = lastMonth(u);
    if (!last) continue;
    const group = groups.find((g) => g.year === last.year && !g.people.some((x) => x.id === u.id));
    if (group) group.people.push(u);
    else groups.push({ year: last.year, people: [u] });
  }
  for (const { year, people } of groups) {
    const accounts = await vacationYears(db, org, people, year, today);
    out.push(...(await together(db, people, async (d, user): Promise<Leaving> => {
      const emp = userEmployment(user, rules);
      const endDate = emp.endDate!;
      const { month } = lastMonth(user)!;
      const account = accounts.get(user.id)!;
      const recordsTime = emp.recordsTime !== false && user.role !== 'payroll';
      const period = await getPeriod(d, org.id, user.id, year, month);
      return {
        userId: user.id,
        name: user.name,
        pn: user.personnel_no ?? '',
        endDate,
        vacation: vacationAtEnd(emp, account),
        unknown: account.unknown,
        requested: account.requested,
        recordsTime,
        balanceMinutes: recordsTime && endDate <= today ? await balanceAtStart(d, org, user, ...nextMonth(year, month)) : null,
        allIn: contractOn(emp, endDate).allIn,
        settles: !!overtimeRulesFor(rules, year, month),
        approved: !!period && isFrozenStatus(period.status),
        otherEnd: await monthsWithOtherEnd(d, org, user, emp),
      };
    })));
  }
  return out.sort(byName);
}

/** The ones of these people whose last day of work lies in a month, by today's entry, also those who record no time. */
export async function leavingIn(db: DbClient, org: OrgRow, users: UserRow[], year: number, month: number, today: string): Promise<Leaving[]> {
  // somebody who came back left then all the same
  const then = users.map((u) => (u.employment?.stays ? { ...u, employment: contractIn(userEmployment(u), monthKey(year, month)) } : u));
  return leavingOf(db, org, then.filter((u) => ((last) => last?.year === year && last.month === month)(lastMonth(u))), today);
}
