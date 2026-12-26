import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { clockTime, isoDate } from '@/domain/fields';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { DAYS_OFF, dutyBlocks, dutyLimits, overnight, rotaDays, type DutyDay } from '@/domain/oncall';
import { addDays, localDateTimeToInstant, toISODate } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { isYouth } from '@/domain/youth';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { bookEntry, entrySchema } from './entries';
import { env } from './env';
import { dutyText, fmtDate, fmtMonth } from './format';
import { closedFor, editRanges, inTx, lockUsers } from './locks';
import { hello, mailPerson } from './mail-person';
import { orgRules, userEmployment, type OrgRow, type UserRow } from './org';
import { orgPlaces } from './places';
import { listAbsences, listEntries, listOrgAbsences, listPeriodsBetween } from './repo';
import { plannedPeople } from './team';

/** Who is on call when. A plan only: hours come into being when the person takes a day over that is past. */
type DutyRow = DutyDay & { userId: string };

export const rotaSchema = z.object({
  from: isoDate,
  weeks: z.number().int().min(1).max(52),
  people: z.array(z.string().uuid()).min(1).max(30),
  start: clockTime,
  end: clockTime,
  daysOff: z.enum(DAYS_OFF),
});
export const changeDutySchema = z.object({ userId: z.string().uuid(), dates: z.array(isoDate).min(1).max(400), to: z.string().uuid().nullable() });

export async function listDuties(db: DbClient, orgId: string, userIds: string[], from: ISODate, to: ISODate): Promise<DutyRow[]> {
  const { rows } = await db.query<DutyRow>(`select user_id as "userId", to_char(date, 'YYYY-MM-DD') as date, start_time as start, end_time as "end" from zt_oncall where org_id = $1 and user_id = any($2::uuid[]) and date between $3 and $4 order by date, user_id`, [orgId, userIds, from, to]);
  return rows;
}
const working = (u: UserRow, d: ISODate) => !((u.employment?.endDate ?? '9999') < d) && !((u.employment?.startDate ?? '0') > d);

export interface PlannedBlock {
  userId: string;
  name: string;
  text: string;
  days: DutyDay[];
  /** On a day off that is approved, or no longer with the company. */
  missing: ISODate[];
  /** How many of the past days are in the records. */
  booked: number;
  past: number;
}

/** What the page of the managers shows: their people, without those who are not planned. */
export async function dutyPlan(db: DbClient, s: Session, from: ISODate, to: ISODate): Promise<{ people: UserRow[]; blocks: PlannedBlock[] }> {
  const people = await plannedPeople(db, s);
  const ids = people.map((u) => u.id);
  const now = new Date().toISOString();
  const duties = await listDuties(db, s.org.id, ids, from, to);
  const absences = (await listOrgAbsences(db, s.org.id, from, addDays(to, 1), 'approved')).filter((a) => !a.half_day);
  const { rows: done } = await db.query<{ user_id: string; date: string }>(`select distinct user_id, to_char(date, 'YYYY-MM-DD') as date from zt_time_entries where org_id = $1 and user_id = any($2::uuid[]) and type = 'oncall' and deleted_at is null and date between $3 and $4`, [s.org.id, ids, from, to]);
  const booked = new Set(done.map((r) => `${r.user_id} ${r.date}`));
  const blocks = people.flatMap((u) =>
    dutyBlocks(duties.filter((d) => d.userId === u.id)).map((b) => {
      const past = b.days.filter((d) => endOf(d, s.org.time_zone) <= now);
      return {
        userId: u.id,
        name: u.name,
        text: dutyText(b),
        days: b.days.map(({ date, start, end }) => ({ date, start, end })),
        missing: b.days.filter((d) => !working(u, d.date) || absences.some((a) => a.user_id === u.id && a.date_from <= d.date && a.date_to >= d.date)).map((d) => d.date),
        booked: past.filter((d) => booked.has(`${u.id} ${d.date}`)).length,
        past: past.length,
      };
    }),
  );
  return { people, blocks: blocks.sort((a, b) => a.days[0].date.localeCompare(b.days[0].date) || a.name.localeCompare(b.name, 'de')) };
}

/** Days ahead on which somebody is on call who will not be there. */
export async function uncoveredDuties(db: DbClient, s: Session, days = 28): Promise<PlannedBlock[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  return (await dutyPlan(db, s, today, addDays(today, days))).blocks.filter((b) => b.missing.length);
}

const endOf = (d: DutyDay, tz: string) => localDateTimeToInstant(overnight(d) ? addDays(d.date, 1) : d.date, d.end, tz);
const listed = (dates: ISODate[]) => dutyBlocks(dates.map((date) => ({ date, start: '00:00', end: '23:59' }))).map((b) => (b.from === b.to ? fmtDate(b.from, { year: false }) : `${fmtDate(b.from, { year: false })} – ${fmtDate(b.to, { year: false })}`)).join(', ');
const monthName = (m: string) => fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5)));

/** What to look at before these days are planned; nothing here forbids it. */
async function dutyHints(db: DbClient, s: Session, team: UserRow[], days: DutyRow[]): Promise<string[]> {
  if (!days.length) return [];
  const [first, last] = [days[0].date, days.at(-1)!.date];
  const rules = orgRules(s.org);
  const known = await listDuties(db, s.org.id, team.map((u) => u.id), addDays(first, -92), addDays(last, 31));
  const absences = (await listOrgAbsences(db, s.org.id, first, last)).filter((a) => a.status !== 'rejected' && !a.half_day);
  const out: string[] = [];
  for (const u of team) {
    const own = days.filter((d) => d.userId === u.id);
    if (!own.length) continue;
    const dates = new Set(own.map((d) => d.date));
    const away = own.filter((d) => absences.some((a) => a.user_id === u.id && a.date_from <= d.date && a.date_to >= d.date)).map((d) => d.date);
    if (away.length) out.push(`${u.name} ist abwesend oder hat frei beantragt: ${listed(away)}`);
    const gone = own.filter((d) => !working(u, d.date)).map((d) => d.date);
    if (gone.length) out.push(`${u.name} ist da nicht im Betrieb beschäftigt: ${listed(gone)}`);
    const replaced = known.filter((k) => k.userId === u.id && dates.has(k.date)).length;
    if (replaced) out.push(`${u.name} ist an ${replaced === 1 ? 'einem dieser Tage' : `${replaced} dieser Tage`} schon eingeteilt. Es gelten dann die neuen Zeiten.`);
    if (isYouth(u.employment ?? {}, own[0].date)) out.push(`${u.name} ist unter 18. Bitte vorher klären, ob Rufbereitschaft erlaubt ist.`);
    if (userEmployment(u, rules).azgExempt) continue;
    const all = [...known.filter((k) => k.userId === u.id && !dates.has(k.date)), ...own];
    const over = dutyLimits(all, rules.oncallByQuarter);
    if (over.days) out.push(`${u.name}: ${over.days.count} Tage Rufbereitschaft ${rules.oncallByQuarter ? `in drei Monaten bis ${monthName(over.days.month)}` : `im ${monthName(over.days.month)}`}, erlaubt sind ${over.days.most} (AZG § 20a).`);
    if (over.rests) out.push(`${u.name}: Rufbereitschaft in ${over.rests.count} Wochenruhen im ${monthName(over.rests.month)}, erlaubt sind 2 (ARG § 6a).`);
  }
  const taken = [...new Set(known.filter((k) => days.some((d) => d.date === k.date && d.userId !== k.userId)).map((k) => k.userId))].map((id) => team.find((u) => u.id === id)?.name);
  if (taken.length) out.push(`An diesen Tagen ist auch schon eingeteilt: ${taken.join(', ')}`);
  return out;
}

export interface RotaPreview {
  blocks: Array<{ name: string; text: string }>;
  hints: string[];
}

async function rotaOf(db: DbClient, s: Session, r: z.infer<typeof rotaSchema>) {
  const team = await plannedPeople(db, s);
  if (r.people.some((id) => !team.some((u) => u.id === id))) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  if (new Set(r.people).size < r.people.length) throw new ApiError(400, 'Eine Person steht zweimal in der Reihe.');
  if (r.from < addDays(toISODate(new Date(), s.org.time_zone), -31)) throw new ApiError(400, 'Der erste Tag liegt mehr als einen Monat zurück.');
  const holidays = holidayMap(yearsInRange(r.from, addDays(r.from, r.weeks * 7)), orgRules(s.org).extraHolidays);
  return { team, days: rotaDays(r, (d) => (holidays.get(d)?.factor ?? 0) >= 1) };
}

export async function previewRota(db: DbClient, s: Session, r: z.infer<typeof rotaSchema>): Promise<RotaPreview> {
  const { team, days } = await rotaOf(db, s, r);
  // week by week, as the turns go
  const weeks = Array.from({ length: r.weeks }, (_, i) => days.filter((d) => d.date >= addDays(r.from, i * 7) && d.date < addDays(r.from, i * 7 + 7)));
  return { blocks: weeks.flatMap((w) => dutyBlocks(w).map((b) => ({ name: team.find((u) => u.id === b.days[0].userId)!.name, text: dutyText(b) }))), hints: await dutyHints(db, s, team, days) };
}

/** Plans the days and tells everybody whose plan is another one now. Returns who could not be told. */
export async function saveRota(db: Db, s: Session, actor: AuditActor, r: z.infer<typeof rotaSchema>): Promise<{ days: number; notTold: string[] }> {
  const { team, days } = await rotaOf(db, s, r);
  if (!days.length) throw new ApiError(400, 'An diesen Tagen ist niemand in Rufbereitschaft.');
  const people = team.filter((u) => r.people.includes(u.id) && days.some((d) => d.userId === u.id));
  const notTold = await changePlan(db, s, actor, people, async (c) => {
    await insertDuties(c, s, days);
  });
  return { days: days.length, notTold };
}

const insertDuties = (c: DbClient, s: Session, days: DutyRow[]) =>
  c.query(
    `insert into zt_oncall (org_id, user_id, date, start_time, end_time, created_by)
     select $1, x.u, x.d, x.a, x.z, $6 from unnest($2::uuid[], $3::date[], $4::text[], $5::text[]) as x(u, d, a, z)
     on conflict (user_id, date) do update set start_time = excluded.start_time, end_time = excluded.end_time, created_by = excluded.created_by, created_at = now()`,
    [s.org.id, days.map((d) => d.userId), days.map((d) => d.date), days.map((d) => d.start), days.map((d) => d.end), s.user.id],
  );

/** Gives days to somebody else (`to`) or takes them off the plan. */
export async function changeDuties(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof changeDutySchema>): Promise<{ notTold: string[] }> {
  const team = await plannedPeople(db, s);
  const [owner, next] = [team.find((u) => u.id === b.userId), b.to && team.find((u) => u.id === b.to)];
  if (!owner || next === undefined) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  if (b.to === b.userId) throw new ApiError(400, 'Bitte eine andere Person wählen.');
  const people = [owner, ...(next ? [next] : [])];
  const notTold = await changePlan(db, s, actor, people, async (c) => {
    const { rows } = await c.query<DutyRow>(`delete from zt_oncall where org_id = $1 and user_id = $2 and date = any($3::date[]) returning user_id as "userId", to_char(date, 'YYYY-MM-DD') as date, start_time as start, end_time as "end"`, [s.org.id, owner.id, b.dates]);
    if (rows.length < new Set(b.dates).size) throw new ApiError(409, 'Der Plan wurde inzwischen geändert. Bitte die Seite neu laden.');
    if (!next) return;
    const own = await listDuties(c, s.org.id, [next.id], b.dates.reduce((a, d) => (d < a ? d : a)), b.dates.reduce((a, d) => (d > a ? d : a)));
    if (own.some((d) => b.dates.includes(d.date))) throw new ApiError(409, `${next.name} ist an einem dieser Tage schon eingeteilt.`);
    await insertDuties(c, s, rows.map((d) => ({ ...d, userId: next.id })));
  });
  return { notTold };
}

/** One change for several people: locked, written down, and told to each whose days ahead are others now. */
async function changePlan(db: Db, s: Session, actor: AuditActor, people: UserRow[], change: (c: DbClient) => Promise<void>): Promise<string[]> {
  const today = toISODate(new Date(), s.org.time_zone);
  const ids = people.map((u) => u.id);
  const all = (c: DbClient) => listDuties(c, s.org.id, ids, '1900-01-01', '9999-12-31');
  const key = (d: DutyRow) => `${d.date} ${d.start} ${d.end}`;
  const changed = await inTx(db, async (c) => {
    await lockUsers(c, ids);
    const before = await all(c);
    await change(c);
    const after = await all(c);
    const out = people.map((u) => {
      const [was, is] = [before, after].map((list) => list.filter((d) => d.userId === u.id));
      const [had, has] = [was, is].map((list) => new Set(list.map(key)));
      return { u, was, gone: was.filter((d) => !has.has(key(d))), added: is.filter((d) => !had.has(key(d))) };
    }).filter((x) => x.gone.length + x.added.length > 0);
    const brief = (list: DutyRow[]) => list.map(({ date, start, end }) => ({ date, start, end }));
    for (const x of out) await audit(c, actor, s.org.id, 'oncall.plan', 'oncall', x.u.id, x.gone.length ? { user_id: x.u.id, days: brief(x.gone) } : null, x.added.length ? { user_id: x.u.id, days: brief(x.added) } : { user_id: x.u.id });
    return out;
  });
  const notTold: string[] = [];
  for (const { u, was, gone, added } of changed) {
    const [less, more] = [gone, added].map((list) => dutyBlocks(list.filter((d) => d.date >= today)));
    if (u.id === s.user.id || less.length + more.length === 0) continue;
    const first = [...less, ...more].map((b) => b.from).sort()[0];
    const isNew = !was.some((d) => d.date >= today);
    const sent = await mailPerson(s.org, u, 'oncall_plan', (t) => ({
      subject: `${isNew ? t('Deine Rufbereitschaft') : t('Deine Rufbereitschaft wurde geändert')} – ${s.org.name}`,
      title: isNew ? t('Deine Rufbereitschaft') : t('Deine Rufbereitschaft wurde geändert'),
      text: [
        hello(u.name, t),
        isNew ? [t('du bist für Rufbereitschaft eingeteilt:'), ...more.map((b) => dutyText(b, t))].join('\n') : [t('deine Rufbereitschaft wurde geändert:'), ...less.map((b) => t('entfällt: {shift}', { shift: dutyText(b, t) })), ...more.map((b) => t('neu: {shift}', { shift: dutyText(b, t) }))].join('\n'),
        t('Die Zeiten für jeden Tag stehen in der App: {link}', { link: `${env.appUrl}/app/woche?d=${first}` }),
      ].join('\n\n'),
    })).catch(() => ({ ok: false }));
    if (!sent.ok) notTold.push(u.name);
  }
  return notTold;
}

/** `due`: is over and not in the records yet; `off`: on an approved day off; `closed`: the month is handed in. */
export type OwnDuty = DutyDay & { state: 'ahead' | 'due' | 'booked' | 'off' | 'closed' };

/** The days on call of the person who looks. */
export async function ownDuties(db: DbClient, s: Pick<Session, 'user' | 'org'>, from: ISODate, to: ISODate): Promise<OwnDuty[]> {
  const duties = (await listDuties(db, s.org.id, [s.user.id], from, to)).filter((d) => working(s.user, d.date));
  if (!duties.length) return [];
  const now = new Date().toISOString();
  const booked = new Set((await listEntries(db, s.org.id, s.user.id, from, to)).filter((e) => e.type === 'oncall').map((e) => e.date));
  const off = (await listAbsences(db, s.org.id, s.user.id, from, to)).filter((a) => a.status === 'approved' && !a.half_day);
  const periods = await listPeriodsBetween(db, s.org.id, s.user.id, from, to);
  return duties.map(({ date, start, end }) => {
    const closed = closedFor(s, periods.find((p) => p.year === Number(date.slice(0, 4)) && p.month === Number(date.slice(5, 7)))?.status);
    const state = booked.has(date) ? 'booked' : off.some((a) => a.date_from <= date && a.date_to >= date) ? 'off' : endOf({ date, start, end }, s.org.time_zone) > now ? 'ahead' : closed ? 'closed' : 'due';
    return { date, start, end, state };
  });
}

/** Puts days on call that are over into the own records, as they were planned. */
export async function bookDuties(db: DbClient, s: Session, actor: AuditActor, dates: ISODate[]): Promise<{ booked: number }> {
  const [from, to] = [dates.reduce((a, d) => (d < a ? d : a)), dates.reduce((a, d) => (d > a ? d : a))];
  return editRanges(db, s, dates.map((d) => ({ userId: s.user.id, from: d, to: d })), async (c) => {
    const due = (await ownDuties(c, s, from, to)).filter((d) => d.state === 'due' && dates.includes(d.date));
    for (const d of due) await bookEntry(c, s, actor, s.user.id, entrySchema.parse({ date: d.date, start: d.start, end: d.end, endNextDay: overnight(d), type: 'oncall', location: orgPlaces(s.org).standard }), s.org.time_zone);
    return { booked: due.length };
  });
}

/** The hours that were planned last, to begin the next plan with. */
export async function lastHours(db: DbClient, orgId: string): Promise<{ start: string; end: string }> {
  const { rows } = await db.query<{ start: string; end: string }>(`select start_time as start, end_time as "end" from zt_oncall where org_id = $1 and start_time <> end_time order by created_at desc, date limit 1`, [orgId]);
  return rows[0] ?? { start: '17:00', end: '08:00' };
}

/** For the plan of the team: who is on call, by day. */
export async function dutiesByDay(db: DbClient, org: OrgRow, userIds: string[], from: ISODate, to: ISODate): Promise<Record<ISODate, DutyRow[]>> {
  const out: Record<ISODate, DutyRow[]> = {};
  for (const d of await listDuties(db, org.id, userIds, from, to)) (out[d.date] ??= []).push(d);
  return out;
}
