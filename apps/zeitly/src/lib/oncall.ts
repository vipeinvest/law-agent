import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { clockTime, isoDate } from '@/domain/fields';
import { forFarm } from '@/domain/farm';
import { holidayMap, yearsInRange } from '@/domain/holidays';
import { DAYS_OFF, dutyBlocks, dutyLimits, overnight, rotaDays, type DutyDay } from '@/domain/oncall';
import { employedWithin } from '@/domain/stays';
import { addDays, localDateTimeToInstant, toISODate } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { isYouth } from '@/domain/youth';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { bookEntry, entrySchema } from './entries';
import { env } from './env';
import { dutyText, fmtDate, fmtMonth } from './format';
import { closedFor, editRanges, inTx, lockedError, lockedMonths, lockUsers } from './locks';
import { hello, mailPerson } from './mail-person';
import { orgRules, userEmployment, type UserRow } from './org';
import { orgPlaces } from './places';
import { listAbsences, listEntries, listEntriesOf, listOrgAbsences, listPeriodsBetween, visibleUsers, type EntryRow, type PeriodRow } from './repo';
import { plannedPeople } from './team';

/** Who is on call when. A plan only: hours come into being when the person takes a day over that is past. */
type DutyRow = DutyDay & { userId: string };

/** An earlier Friday must not turn the night into a few hours of the same day. */
const fridayFits = (r: { start: string; end: string; friday?: string }) => !r.friday || overnight({ start: r.friday, end: r.end }) === overnight(r);
export const rotaSchema = z.object({
  from: isoDate,
  weeks: z.number().int().min(1).max(52),
  people: z.array(z.string().uuid()).min(1).max(30),
  every: z.number().int().min(1).max(60).optional(),
  start: clockTime,
  end: clockTime,
  friday: clockTime.optional(),
  daysOff: z.enum(DAYS_OFF),
});
export const changeDutySchema = z.object({ userId: z.string().uuid(), dates: z.array(isoDate).min(1).max(400), to: z.string().uuid().nullable() });

export async function listDuties(db: DbClient, orgId: string, userIds: string[], from: ISODate, to: ISODate): Promise<DutyRow[]> {
  const { rows } = await db.query<DutyRow>(`select user_id as "userId", to_char(date, 'YYYY-MM-DD') as date, start_time as start, end_time as "end" from zt_oncall where org_id = $1 and user_id = any($2::uuid[]) and date between $3 and $4 order by date, user_id`, [orgId, userIds, from, to]);
  return rows;
}
/** The booking of this duty: on call at some time of it, or without times on its day. A part after midnight belongs to the evening before. */
const isBooked = (d: DutyDay, entries: Array<Pick<EntryRow, 'date' | 'type' | 'start_at' | 'end_at'>>, tz: string): boolean =>
  entries.some((e) => e.type === 'oncall' && (e.start_at && e.end_at ? instant(e.start_at) < endOf(d, tz) && instant(e.end_at) > startOf(d, tz) : e.date === d.date));
const instant = (x: string) => new Date(x).toISOString();
export const startOf = (d: DutyDay, tz: string) => localDateTimeToInstant(d.date, d.start, tz);
export const endOf = (d: DutyDay, tz: string) => localDateTimeToInstant(overnight(d) ? addDays(d.date, 1) : d.date, d.end, tz);
const working = (u: UserRow, d: ISODate) => employedWithin(u.employment ?? {}, d, d);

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
  /** Past days that are not, though the person was there, and can still be entered. */
  due: ISODate[];
  /** And those that cannot, as the month is closed. */
  closed: number;
  /** Hears of a change by mail. */
  mailed: boolean;
}
/** Everybody the manager leads, also those who left or no longer record time: their days on call need somebody else. */
const everybody = (db: DbClient, s: Session) => visibleUsers(db, s.user, { includeInactive: true });

/** What the page of the managers shows: their people, without those who are not planned. */
export async function dutyPlan(db: DbClient, s: Session, from: ISODate, to: ISODate): Promise<{ people: UserRow[]; blocks: PlannedBlock[] }> {
  const [people, all] = [await plannedPeople(db, s), await everybody(db, s)];
  const ids = all.map((u) => u.id);
  const tz = s.org.time_zone;
  const [now, today] = [new Date().toISOString(), toISODate(new Date(), tz)];
  const duties = await listDuties(db, s.org.id, ids, from, to);
  const onDuty = [...new Set(duties.map((d) => d.userId))];
  const absences = (await listOrgAbsences(db, s.org.id, from, addDays(to, 1), 'approved')).filter((a) => !a.half_day);
  const entries = onDuty.length ? (await listEntriesOf(db, s.org.id, onDuty, from, addDays(to, 1))).filter((e) => e.type === 'oncall') : [];
  const { rows: periods } = await db.query<Pick<PeriodRow, 'user_id' | 'year' | 'month' | 'status'>>(`select user_id, year, month, status from zt_periods where org_id = $1 and user_id = any($2::uuid[])`, [s.org.id, onDuty]);
  const closed = new Set(periods.filter((p) => closedFor(s, p.status)).map((p) => `${p.user_id} ${p.year}-${String(p.month).padStart(2, '0')}`));
  const blocks = all.filter((u) => onDuty.includes(u.id)).flatMap((u) => {
    const own = entries.filter((e) => e.user_id === u.id);
    const stays = people.some((p) => p.id === u.id);
    return dutyBlocks(duties.filter((d) => d.userId === u.id)).map((b) => {
      const past = b.days.filter((d) => endOf(d, tz) <= now);
      const booked = past.filter((d) => isBooked(d, own, tz));
      const missing = b.days.filter((d) => !working(u, d.date) || (!stays && d.date >= today) || absences.some((a) => a.user_id === u.id && a.date_from <= d.date && a.date_to >= d.date)).map((d) => d.date);
      const absent = past.filter((d) => !booked.includes(d) && !missing.includes(d.date)).map((d) => d.date);
      const due = absent.filter((d) => !closed.has(`${u.id} ${d.slice(0, 7)}`));
      return {
        userId: u.id,
        name: u.name,
        text: dutyText(b.days),
        days: b.days.map(({ date, start, end }) => ({ date, start, end })),
        missing,
        booked: booked.length,
        past: past.length,
        due,
        closed: absent.length - due.length,
        mailed: u.active && !!u.email && u.id !== s.user.id,
      };
    });
  });
  return { people, blocks: blocks.sort((a, b) => a.days[0].date.localeCompare(b.days[0].date) || byName(a, b)) };
}

/** Days ahead on which somebody is on call who will not be there. */
export async function uncoveredDuties(db: DbClient, s: Session, days = 28): Promise<Array<{ name: string; text: string }>> {
  const today = toISODate(new Date(), s.org.time_zone);
  // the night that began yesterday still goes on
  const now = new Date().toISOString();
  const { blocks } = await dutyPlan(db, s, addDays(today, -1), addDays(today, days));
  return blocks.flatMap((b) => {
    const open = b.days.filter((d) => b.missing.includes(d.date) && endOf(d, s.org.time_zone) > now);
    return open.length ? [{ name: b.name, text: dutyBlocks(open).map((x) => dutyText(x.days)).join('; ') }] : [];
  });
}

const listed = (dates: ISODate[]) => dutyBlocks(dates.map((date) => ({ date, start: '00:00', end: '23:59' }))).map((b) => (b.from === b.to ? fmtDate(b.from, { year: false }) : `${fmtDate(b.from, { year: false })} – ${fmtDate(b.to, { year: false })}`)).join(', ');
/** "Jänner 2027 (17 Tage), Februar 2027 (14 Tage) und 2 weiteren Monaten" */
const monthsOf = (list: Array<{ month: string; count: number }>, unit: string): string =>
  list.slice(0, 3).map(({ month: m, count }) => `${fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5)))} (${count} ${unit})`).join(', ') + (list.length > 3 ? ` und ${list.length - 3} ${list.length === 4 ? 'weiteren Monat' : 'weiteren Monaten'}` : '');

/** What to look at before these days are planned; nothing here forbids it. */
async function dutyHints(db: DbClient, s: Session, team: UserRow[], days: DutyRow[]): Promise<string[]> {
  if (!days.length) return [];
  const [first, last] = [days[0].date, days.at(-1)!.date];
  const rules = orgRules(s.org);
  const known = await listDuties(db, s.org.id, team.map((u) => u.id), addDays(first, -92), addDays(last, 92));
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
    const over = dutyLimits(all, rules.oncallByQuarter, own);
    if (over.days.length) out.push(`${u.name}: mehr als ${over.most} Tage Rufbereitschaft ${rules.oncallByQuarter ? 'in drei Monaten bis' : 'im'} ${monthsOf(over.days, 'Tage')}. Erlaubt sind ${over.most} (AZG § 20a).`);
    if (over.rests.length) out.push(`${u.name}: Rufbereitschaft in mehr als 2 Wochenruhen im ${monthsOf(over.rests, 'Wochenruhen')}. Erlaubt sind 2 (ARG § 6a).`);
  }
  const taken = [...new Set(known.filter((k) => days.some((d) => d.date === k.date && d.userId !== k.userId)).map((k) => k.userId))].map((id) => team.find((u) => u.id === id)?.name);
  if (taken.length) out.push(`An diesen Tagen ist auch schon eingeteilt: ${taken.join(', ')}`);
  return out.map((text) => forFarm(rules, text));
}

export interface RotaPreview {
  blocks: Array<{ name: string; text: string }>;
  hints: string[];
}

async function rotaOf(db: DbClient, s: Session, r: z.infer<typeof rotaSchema>) {
  if (!fridayFits(r)) throw new ApiError(400, overnight(r) ? 'Freitags muss der Beginn nach dem Ende der Nacht davor liegen.' : 'Freitags muss der Beginn vor dem Ende liegen.');
  const team = await plannedPeople(db, s);
  if (r.people.some((id) => !team.some((u) => u.id === id))) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  if (new Set(r.people).size < r.people.length) throw new ApiError(400, 'Eine Person steht zweimal in der Reihe.');
  if (r.from < addDays(toISODate(new Date(), s.org.time_zone), -31)) throw new ApiError(400, 'Der erste Tag liegt mehr als einen Monat zurück.');
  if (r.from > addDays(toISODate(new Date(), s.org.time_zone), 366)) throw new ApiError(400, 'Der erste Tag liegt mehr als ein Jahr in der Zukunft.');
  const holidays = holidayMap(yearsInRange(r.from, addDays(r.from, r.weeks * 7)), orgRules(s.org).extraHolidays);
  return { team, days: rotaDays(r, (d) => (holidays.get(d)?.factor ?? 0) >= 1) };
}

export async function previewRota(db: DbClient, s: Session, r: z.infer<typeof rotaSchema>): Promise<RotaPreview> {
  const { team, days } = await rotaOf(db, s, r);
  // as the turns go: week by week, or one duty after the other
  const weeks = r.every ? days.map((d) => [d]) : Array.from({ length: r.weeks }, (_, i) => days.filter((d) => d.date >= addDays(r.from, i * 7) && d.date < addDays(r.from, i * 7 + 7)));
  return { blocks: weeks.flatMap((w) => dutyBlocks(w).map((b) => ({ name: team.find((u) => u.id === b.days[0].userId)!.name, text: dutyText(b.days) }))), hints: await dutyHints(db, s, team, days) };
}

/** Plans the days and tells everybody whose plan is another one now. Returns who could not be told. */
export async function saveRota(db: Db, s: Session, actor: AuditActor, r: z.infer<typeof rotaSchema>): Promise<{ days: number; notTold: string[] }> {
  const { team, days } = await rotaOf(db, s, r);
  if (!days.length) throw new ApiError(400, 'An diesen Tagen ist niemand in Rufbereitschaft.');
  const people = team.filter((u) => r.people.includes(u.id) && days.some((d) => d.userId === u.id));
  const notTold = await changePlan(db, s, actor, people, async (c) => {
    for (const u of people) await assertOpen(c, s, u.id, days.filter((d) => d.userId === u.id).map((d) => d.date));
    await insertDuties(c, s, days);
  });
  return { days: days.length, notTold };
}

/** The plan of a month that is closed stays as it was, like the shifts of it. */
async function assertOpen(c: DbClient, s: Session, userId: string, dates: ISODate[]): Promise<void> {
  const locked = await lockedMonths(c, s, userId, minOf(dates), maxOf(dates));
  const theirs = locked.filter((p) => dates.some((d) => Number(d.slice(0, 4)) === p.year && Number(d.slice(5, 7)) === p.month));
  if (theirs.length) throw lockedError(s, theirs, 'other');
}
const minOf = (dates: ISODate[]) => dates.reduce((a, d) => (d < a ? d : a));
const maxOf = (dates: ISODate[]) => dates.reduce((a, d) => (d > a ? d : a));

const insertDuties = (c: DbClient, s: Session, days: DutyRow[]) =>
  c.query(
    `insert into zt_oncall (org_id, user_id, date, start_time, end_time, created_by)
     select $1, x.u, x.d, x.a, x.z, $6 from unnest($2::uuid[], $3::date[], $4::text[], $5::text[]) as x(u, d, a, z)
     on conflict (user_id, date) do update set start_time = excluded.start_time, end_time = excluded.end_time, created_by = excluded.created_by, created_at = now()`,
    [s.org.id, days.map((d) => d.userId), days.map((d) => d.date), days.map((d) => d.start), days.map((d) => d.end), s.user.id],
  );

/** Gives days to somebody else (`to`) or takes them off the plan. */
export async function changeDuties(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof changeDutySchema>): Promise<{ notTold: string[] }> {
  const [owner, next] = [(await everybody(db, s)).find((u) => u.id === b.userId), b.to && (await plannedPeople(db, s)).find((u) => u.id === b.to)];
  if (!owner || next === undefined) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  if (b.to === b.userId) throw new ApiError(400, 'Bitte eine andere Person wählen.');
  const people = [owner, ...(next ? [next] : [])];
  const notTold = await changePlan(db, s, actor, people, async (c) => {
    for (const u of people) await assertOpen(c, s, u.id, b.dates);
    const { rows } = await c.query<DutyRow>(`delete from zt_oncall where org_id = $1 and user_id = $2 and date = any($3::date[]) returning user_id as "userId", to_char(date, 'YYYY-MM-DD') as date, start_time as start, end_time as "end"`, [s.org.id, owner.id, b.dates]);
    if (rows.length < new Set(b.dates).size) throw new ApiError(409, 'Der Plan wurde inzwischen geändert. Bitte die Seite neu laden.');
    if (!next) return;
    // whoever did it keeps it, or it would stand in the records of both
    const entries = await listEntries(c, s.org.id, owner.id, minOf(b.dates), addDays(maxOf(b.dates), 1));
    const done = rows.filter((d) => isBooked(d, entries, s.org.time_zone)).map((d) => d.date);
    if (done.length) throw new ApiError(409, `${owner.name} hat die Rufbereitschaft am ${listed(done)} schon in den Zeiten. Bitte diese Tage nicht auswählen oder zuerst die Buchung löschen.`);
    const own = await listDuties(c, s.org.id, [next.id], minOf(b.dates), maxOf(b.dates));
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
    if (u.id === s.user.id || !u.active || less.length + more.length === 0) continue;
    const first = [...less, ...more].map((b) => b.from).sort()[0];
    const isNew = !was.some((d) => d.date >= today);
    const sent = await mailPerson(s.org, u, 'oncall_plan', (t) => ({
      subject: `${isNew ? t('Deine Rufbereitschaft') : t('Deine Rufbereitschaft wurde geändert')} – ${s.org.name}`,
      title: isNew ? t('Deine Rufbereitschaft') : t('Deine Rufbereitschaft wurde geändert'),
      text: [
        hello(u.name, t),
        isNew ? [t('du bist für Rufbereitschaft eingeteilt:'), ...more.map((b) => dutyText(b.days, t))].join('\n') : [t('deine Rufbereitschaft wurde geändert:'), ...less.map((b) => t('entfällt: {shift}', { shift: dutyText(b.days, t) })), ...more.map((b) => t('neu: {shift}', { shift: dutyText(b.days, t) }))].join('\n'),
        t('Die Zeiten für jeden Tag stehen in der App: {link}', { link: `${env.appUrl}/app/woche?d=${first}` }),
      ].join('\n\n'),
    })).catch(() => ({ ok: false }));
    if (!sent.ok) notTold.push(u.name);
  }
  return notTold;
}

/** For the mail about somebody who is away: the days on call that need somebody else. Null when there are none. */
export async function dutiesLeft(db: DbClient, s: Session, person: UserRow, from: ISODate, to: ISODate): Promise<string | null> {
  const now = new Date().toISOString();
  const open = (await listDuties(db, s.org.id, [person.id], from, to)).filter((d) => endOf(d, s.org.time_zone) > now);
  if (!open.length) return null;
  return `In Rufbereitschaft eingeteilt:\n${dutyBlocks(open).map((b) => dutyText(b.days)).join('\n')}\n\nJemand anderen einteilen: ${env.appUrl}/admin/rufbereitschaft`;
}

/** `due`: is over and not in the records yet; `off`: on an approved day off; `closed`: the month is handed in. */
export type OwnDuty = DutyDay & { state: 'ahead' | 'due' | 'booked' | 'off' | 'closed' };

/** The days on call of a person, by default of the one who looks. */
export async function ownDuties(db: DbClient, s: Pick<Session, 'user' | 'org'>, from: ISODate, to: ISODate, person: UserRow = s.user): Promise<OwnDuty[]> {
  const duties = (await listDuties(db, s.org.id, [person.id], from, to)).filter((d) => working(person, d.date));
  if (!duties.length) return [];
  const tz = s.org.time_zone;
  const now = new Date().toISOString();
  const entries = await listEntries(db, s.org.id, person.id, from, addDays(to, 1));
  const off = (await listAbsences(db, s.org.id, person.id, from, to)).filter((a) => a.status === 'approved' && !a.half_day);
  const periods = await listPeriodsBetween(db, s.org.id, person.id, from, to);
  return duties.map(({ date, start, end }) => {
    const d = { date, start, end };
    const closed = closedFor(s, periods.find((p) => p.year === Number(date.slice(0, 4)) && p.month === Number(date.slice(5, 7)))?.status);
    const state = isBooked(d, entries, tz) ? 'booked' : off.some((a) => a.date_from <= date && a.date_to >= date) ? 'off' : endOf(d, tz) > now ? 'ahead' : closed ? 'closed' : 'due';
    return { ...d, state };
  });
}

/** Puts days on call that are over into the records, as they were planned: the own ones, or a manager for somebody who does not use the app. */
export async function bookDuties(db: DbClient, s: Session, actor: AuditActor, dates: ISODate[], person: UserRow = s.user): Promise<{ booked: number }> {
  return editRanges(db, s, dates.map((d) => ({ userId: person.id, from: d, to: d })), async (c) => {
    const due = (await ownDuties(c, s, minOf(dates), maxOf(dates), person)).filter((d) => d.state === 'due' && dates.includes(d.date));
    for (const d of due) await bookEntry(c, s, actor, person.id, entrySchema.parse({ date: d.date, start: d.start, end: d.end, endNextDay: overnight(d), type: 'oncall', location: orgPlaces(s.org).standard }), s.org.time_zone);
    return { booked: due.length };
  });
}

export const bookDutiesSchema = z.object({ dates: z.array(isoDate).min(1).max(62) });

/** The hours that were planned last, to begin the next plan with. */
export async function lastHours(db: DbClient, orgId: string): Promise<{ start: string; end: string; friday?: string }> {
  // the latest plan for a day before Friday, and how the Fridays of the same plan began
  const { rows } = await db.query<{ start: string; end: string; friday: string | null }>(
    `select o.start_time as start, o.end_time as "end",
            (select min(f.start_time) from zt_oncall f where f.org_id = o.org_id and f.created_at = o.created_at and extract(isodow from f.date) = 5 and f.end_time = o.end_time and f.start_time < o.start_time) as friday
       from zt_oncall o where o.org_id = $1 and o.start_time <> o.end_time order by (extract(isodow from o.date) = 5), o.created_at desc, o.date limit 1`,
    [orgId],
  );
  if (!rows[0]) return { start: '17:00', end: '08:00' };
  const { friday, ...hours } = rows[0];
  return friday ? { ...hours, friday } : hours;
}
