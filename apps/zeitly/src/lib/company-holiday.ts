import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { addDays, eachDay, toISODate } from '@/domain/time';
import type { Absence } from '@/domain/types';
import { countAbsenceDays, isEmployed } from '@/domain/workday';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { fmtRange } from './format';
import { closedFor, inTx, lockUsers } from './locks';
import { dropFromNotice, noticePeople, sendNotice } from './notices';
import { orgRules, userEmployment, type UserRow } from './org';
import { plannedByDay } from './period';
import { insertAbsence, listOrgAbsences, softDeleteAbsence, toAbsence, visibleUsers, type AbsenceRow, type PeriodRow } from './repo';
import { listPublishedShifts } from './repo-v2';
import { withdrawAutoBookings } from './roster';
import { vacationYears } from './vacation';

/** Longer than any company closes; stops a mistyped year. */
const MAX_DAYS = 42;
const NOTE = 'Betriebsurlaub';

export interface HolidayPerson {
  id: string;
  name: string;
  departmentId: string | null;
  /**
   * open: can be entered. short: can, but the account does not hold enough days. away: is off on all of the days
   * already. none: has no working day in it. closed: a month of it is closed. own: one's own vacation is a request.
   */
  status: 'open' | 'short' | 'away' | 'none' | 'closed' | 'own';
  /** Vacation days it takes. */
  days: number;
  /** What is left in the account afterwards, per year; below zero when there is not enough. */
  left: Array<{ year: number; days: number }>;
  /** Off on some of the days already; those stay as they are. */
  partly: boolean;
  /** One of these is a request nobody has decided yet. */
  requested: boolean;
  /** Published shifts on the days, which then have nobody. */
  shifts: number;
  /** Nobody has entered with how many days the account starts, so it may hold more. */
  noStart: boolean;
  /** … and the account is so new that its number would say nothing. */
  unknown: boolean;
}
type Span = { from: string; to: string; half?: boolean };
type Line = HolidayPerson & { user: UserRow; spans: Span[] };

function checkRange({ from, to }: Span): void {
  if (to < from) throw new ApiError(400, 'Das Ende liegt vor dem Beginn.');
  if (to > addDays(from, MAX_DAYS - 1)) throw new ApiError(400, 'Ein Betriebsurlaub kann höchstens sechs Wochen dauern. Bitte das Ende prüfen.');
}

/** What a company holiday means for each of these people. Days somebody is off already, or not employed, are left out. */
async function linesFor(db: DbClient, s: Session, users: UserRow[], range: Span): Promise<Line[]> {
  const { from, to } = range;
  const rules = orgRules(s.org);
  const ids = users.map((u) => u.id);
  // with a roster the open days of a week depend on its other days, so what is taken shows in whole weeks around it
  const [first, last] = [addDays(from, -7), addDays(to, 7)];
  const wide = [addDays(first, -7), addDays(last, 7)] as const;
  const firstYear = Number(from.slice(0, 4));
  const lastYear = Number(to.slice(0, 4));
  // the year after as well: what is taken now is missing in what it starts with
  const years = Array.from({ length: lastYear - firstYear + 2 }, (_, i) => firstYear + i);
  const today = toISODate(new Date(), s.org.time_zone);
  const [entered, shifts, periods, ...accounts] = await Promise.all([
    listOrgAbsences(db, s.org.id, ...wide),
    listPublishedShifts(db, s.org.id, ...wide, ids),
    db.query<Pick<PeriodRow, 'user_id' | 'year' | 'month' | 'status'>>(`select user_id, year, month, status from zt_periods where org_id = $1 and user_id = any($2::uuid[]) and make_date(year, month, 1) between date_trunc('month', $3::date) and $4::date`, [s.org.id, ids, from, to]),
    ...years.map((y) => vacationYears(db, s.org, users, y, today)),
  ]);
  return users.map((user): Line => {
    const employment = userEmployment(user, rules);
    const mine = entered.filter((a) => a.user_id === user.id && a.status !== 'rejected');
    const inRange = mine.filter((a) => a.date_from <= to && a.date_to >= from);
    const all: Span[] = [];
    for (const d of eachDay(from, to)) {
      if (!isEmployed(employment, d)) continue;
      // some hours off give way to the day
      const taken = inRange.filter((a) => a.date_from <= d && a.date_to >= d).reduce((n, a) => n + (a.minutes ? 0 : a.half_day ? 0.5 : 1), 0);
      const before = all.at(-1);
      if (taken >= 1) continue;
      if (taken > 0) all.push({ from: d, to: d, half: true });
      else if (before && !before.half && addDays(before.to, 1) === d) before.to = d;
      else all.push({ from: d, to: d });
    }
    const plannedMinutes = plannedByDay(shifts.filter((x) => x.user_id === user.id), mine);
    const known = mine.map(toAbsence);
    const added = (spans: Span[]) => spans.map((x, i): Absence => ({ id: `new-${i}`, userId: user.id, dateFrom: x.from, dateTo: x.to, type: 'vacation', portion: x.half ? 0.5 : 1, note: null, status: 'approved' }));
    const count = (a: string, b: string, spans: Span[]) => (a > b ? 0 : countAbsenceDays({ rules, employment, absences: [...known, ...added(spans)], plannedMinutes, from: a, to: b, includeRequested: true }).vacation);
    const spans = all.filter((x) => count(x.from, x.to, all) > count(x.from, x.to, []));
    const takes = (a: string, b: string) => count(a, b, spans) - count(a, b, []);
    let missing = 0;
    const left: HolidayPerson['left'] = [];
    let short = false;
    for (const [i, year] of years.entries()) {
      const v = accounts[i].get(user.id)!;
      // days before the account starts are part of its number
      const begin = [first, `${year}-01-01`, v.start?.date ?? ''].sort().at(-1)!;
      const end = last < `${year}-12-31` ? last : `${year}-12-31`;
      missing = takes(begin, end) + (v.carryOver === null ? 0 : missing);
      const days = Math.round((v.left - missing) * 100) / 100;
      if (days < 0 && missing > 0 && !v.unknown) short = true;
      if (year <= lastYear || (days < 0 && missing > 0)) left.push({ year, days });
    }
    const closed = periods.rows.some((p) => p.user_id === user.id && closedFor(s, p.status) && spans.some((x) => x.from.slice(0, 7) <= monthOf(p) && x.to.slice(0, 7) >= monthOf(p)));
    const own = user.id === s.user.id && !hasRole(s.user, 'admin');
    return {
      user,
      spans,
      id: user.id,
      name: user.name,
      departmentId: user.department_id,
      status: own ? 'own' : !spans.length ? (inRange.length ? 'away' : 'none') : closed ? 'closed' : short ? 'short' : 'open',
      days: takes(first, last),
      left,
      partly: inRange.length > 0,
      requested: inRange.some((a) => a.status === 'requested'),
      shifts: shifts.filter((x) => x.user_id === user.id && !x.adopted_entry_id && spans.some((p) => p.from <= x.date && p.to >= x.date)).length,
      noStart: accounts[0].get(user.id)!.carryOver === null && !accounts[0].get(user.id)!.start,
      unknown: accounts[0].get(user.id)!.unknown,
    };
  });
}
const monthOf = (p: { year: number; month: number }) => `${p.year}-${String(p.month).padStart(2, '0')}`;

/** As in the calendar of absences: payroll is often an office outside the company. */
const peopleOf = async (db: DbClient, s: Session, opts: { includeInactive?: boolean } = {}) => (await visibleUsers(db, s.user, opts)).filter((u) => u.role !== 'payroll');

export async function previewCompanyHoliday(db: DbClient, s: Session, range: Span): Promise<HolidayPerson[]> {
  checkRange(range);
  return (await linesFor(db, s, await peopleOf(db, s), range)).map(({ user: _u, spans: _s, ...p }) => p);
}

export const holidaySchema = z.object({
  /** Made by the page: saved twice after a lost answer, it is there once. Also the id of the notice. */
  id: z.string().uuid(),
  from: isoDate,
  to: isoDate,
  userIds: z.array(z.string().uuid()).min(1).max(5000),
  /** Vacation is agreed with each person (§ 4 UrlG), nobody can order it. */
  agreed: z.literal(true),
  /** Of these, who was shown with too few days. Anybody else who is short by now is left out. */
  shortIds: z.array(z.string().uuid()).max(5000).default([]),
  tell: z.boolean().default(false),
});

export interface HolidayResult {
  count: number;
  /** Chosen, but by now there was nothing to enter for them. */
  skipped: string[];
  told: number;
}

/** Enters vacation for everybody chosen, all of it or nothing. */
export async function enterCompanyHoliday(db: DbClient, s: Session, actor: AuditActor, b: z.output<typeof holidaySchema>): Promise<HolidayResult> {
  checkRange(b);
  const ids = new Set(b.userIds);
  const users = (await peopleOf(db, s)).filter((u) => ids.has(u.id));
  if (users.length !== ids.size) throw new ApiError(404, 'Eine ausgewählte Person gibt es nicht mehr oder sie gehört nicht zu deinem Team. Bitte die Seite neu laden.');
  return inTx(db, async (c) => {
    await lockUsers(c, [...ids]);
    const already = await c.query<{ user_id: string; live: boolean }>(`select user_id, bool_or(deleted_at is null) as live from zt_absences where org_id = $1 and batch = $2 group by user_id`, [s.org.id, b.id]);
    const entered = new Set(already.rows.filter((r) => r.live).map((r) => r.user_id));
    if (already.rows.length && !entered.size) throw new ApiError(409, 'Dieser Betriebsurlaub wurde inzwischen zurückgenommen. Bitte die Seite neu laden.');
    if (!entered.size) {
      for (const p of await linesFor(c, s, users, b)) {
        if (p.status !== 'open' && !(p.status === 'short' && b.shortIds.includes(p.id))) continue;
        entered.add(p.id);
        for (const x of p.spans) {
          const row = await insertAbsence(c, s.org.id, p.id, s.user.id, { dateFrom: x.from, dateTo: x.to, type: 'vacation', halfDay: !!x.half, note: NOTE, status: 'approved', batch: b.id });
          await audit(c, actor, s.org.id, 'absence.create', 'absence', row.id, null, row);
          await withdrawAutoBookings(c, s, actor, row);
        }
      }
      if (!entered.size) throw new ApiError(409, 'Für die ausgewählten Personen gibt es in diesem Zeitraum nichts mehr einzutragen. Bitte die Seite neu laden.');
    }
    const when = b.from === b.to ? `Am ${fmtRange(b.from, b.to)}` : `Vom ${fmtRange(b.from, b.to).replace(' – ', ' bis ')}`;
    const text = `${when} ist Betriebsurlaub. Deine Arbeitstage in dieser Zeit sind als Urlaub eingetragen; Tage, an denen du schon abwesend bist, bleiben, wie sie sind.\n\nStimmt etwas nicht, melde dich bitte gleich bei ${s.user.name}.`;
    // the same notice again is there once
    const told = b.tell ? await tell(c, s, actor, b.id, [...entered], 'Betriebsurlaub', text, b.to) : 0;
    return { count: entered.size, skipped: users.filter((u) => !entered.has(u.id)).map((u) => u.name), told };
  });
}

/** As a notice of the app, to be confirmed as read. The mails go out afterwards, see mailNotice. */
async function tell(c: DbClient, s: Session, actor: AuditActor, id: string, userIds: string[], title: string, body: string, until: string): Promise<number> {
  const ids = (await noticePeople(c, s)).filter((u) => userIds.includes(u.id)).map((u) => u.id);
  if (!ids.length) return 0;
  const over = until < toISODate(new Date(), s.org.time_zone);
  return (await sendNotice(c, s, actor, { id, title, body, showUntil: over ? null : until, to: { kind: 'people', ids }, mail: true })).count;
}

export interface CompanyHoliday extends Span {
  id: string;
  people: number;
}

/** Whose company holiday one can take back: not one's own, as with every approved absence, except for admins. */
const removable = async (db: DbClient, s: Session) => (await peopleOf(db, s, { includeInactive: true })).filter((u) => u.id !== s.user.id || hasRole(s.user, 'admin'));

/** Company holidays of the people one sees that are ahead or not long over. */
export async function companyHolidays(db: DbClient, s: Session): Promise<CompanyHoliday[]> {
  const ids = (await removable(db, s)).map((u) => u.id);
  const { rows } = await db.query<CompanyHoliday>(
    `select batch as id, min(date_from) as "from", max(date_to) as "to", count(distinct user_id)::int as people from zt_absences
     where org_id = $1 and batch is not null and deleted_at is null and status = 'approved' and user_id = any($2::uuid[]) group by batch having max(date_to) >= $3 order by min(date_from), batch`,
    [s.org.id, ids, addDays(toISODate(new Date(), s.org.time_zone), -31)],
  );
  return rows;
}

export const holidayRemovalSchema = z.object({ id: z.string().uuid(), notice: z.string().uuid().nullable().default(null) });

/** Takes a company holiday back, except in closed months. A manager takes back the part of their team. */
export async function removeCompanyHoliday(db: DbClient, s: Session, actor: AuditActor, b: z.output<typeof holidayRemovalSchema>): Promise<{ count: number; left: string[]; told: number }> {
  const users = new Map((await removable(db, s)).map((u) => [u.id, u]));
  return inTx(db, async (c) => {
    const find = async () => (await c.query<AbsenceRow>(`select * from zt_absences where org_id = $1 and batch = $2 and deleted_at is null and status = 'approved' and user_id = any($3::uuid[]) order by date_from`, [s.org.id, b.id, [...users.keys()]])).rows;
    await lockUsers(c, (await find()).map((a) => a.user_id));
    const rows = await find();
    // sent twice after a lost answer: say what is gone
    const before = async () => (await c.query<{ n: number }>(`select count(distinct user_id)::int as n from zt_absences where org_id = $1 and batch = $2 and deleted_at is not null and user_id = any($3::uuid[])`, [s.org.id, b.id, [...users.keys()]])).rows[0].n;
    if (!rows.length) return { count: await before(), left: [], told: 0 };
    const closed = await c.query<{ user_id: string; status: PeriodRow['status'] }>(
      `select distinct p.user_id, p.status from zt_periods p join zt_absences a on a.user_id = p.user_id and a.batch = $2 and a.deleted_at is null and a.status = 'approved' and make_date(p.year, p.month, 1) between date_trunc('month', a.date_from) and a.date_to where p.org_id = $1`,
      [s.org.id, b.id],
    );
    const kept = new Set(closed.rows.filter((p) => closedFor(s, p.status)).map((p) => p.user_id));
    const gone = rows.filter((a) => !kept.has(a.user_id));
    for (const a of gone) {
      await softDeleteAbsence(c, s.org.id, a.id);
      await audit(c, actor, s.org.id, 'absence.delete', 'absence', a.id, a, null);
    }
    const ids = [...new Set(gone.map((a) => a.user_id))];
    // also those whose entry was taken out singly before
    const none = await c.query<{ user_id: string }>(`select user_id from zt_absences where org_id = $1 and batch = $2 and user_id = any($3::uuid[]) group by user_id having not bool_or(deleted_at is null and status = 'approved')`, [s.org.id, b.id, [...users.keys()]]);
    await dropFromNotice(c, s.org.id, b.id, none.rows.map((r) => r.user_id));
    const [from, to] = [rows.map((a) => a.date_from).sort()[0], rows.map((a) => a.date_to).sort().at(-1)!];
    const text = `Der Betriebsurlaub (${fmtRange(from, to)}) wurde zurückgenommen. Die Urlaubstage, die dafür eingetragen waren, sind wieder frei.\n\nFragen beantwortet ${s.user.name}.`;
    const told = b.notice && ids.length ? await tell(c, s, actor, b.notice, ids, 'Betriebsurlaub zurückgenommen', text, to) : 0;
    return { count: ids.length, left: [...new Set(rows.filter((a) => kept.has(a.user_id)).map((a) => users.get(a.user_id)!.name))], told };
  });
}
