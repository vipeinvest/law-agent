import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { endOf, journeyRules, journeyRulesSchema, journeySchema, journeyWorth, lastDay, MAX_JOURNEY_DAYS, nightsOf, sharedDays, startOf, totalOf, type Journey, type JourneyInput, type JourneyRules, type Worth } from '@/domain/journeys';
import { fmtAmount, isCounted, JOURNEY_ITEMS } from '@/domain/pay-items';
import { contractAt } from '@/domain/stays';
import { eachDay, monthRange, toISODate, toLocalTime } from '@/domain/time';
import { firstTripDay } from '@/domain/trips';
import type { ISODate } from '@/domain/types';
import { tk } from '@/i18n/core';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { env } from './env';
import { ABSENCE_LABELS, fmtDate } from './format';
import { inTx, lockUsers } from './locks';
import { hello, mailPerson } from './mail-person';
import { userEmployment, type OrgRow, type UserRow } from './org';
import { insertPayItem, lateItems, lockPayItems, payableUsers, payItems, type LateItems, type PayItem, type Returned } from './pay-items';

interface Row {
  id: string;
  user_id: string;
  from_date: string;
  from_time: string;
  to_date: string;
  to_time: string;
  destination: string;
  country: string | null;
  purpose: string;
  nights: number;
  meals: Record<string, number>;
  refused: string | null;
  paid: boolean;
  day_amount: string | number | null;
  night_amount: string | number | null;
  nothing_due: boolean;
  version: string;
}
/** The day that decides on the month, as `lastDay` has it. */
export const LAST_DAY = `(case when to_time = '00:00' then to_date - 1 else to_date end)`;
const OPEN = `day_item is null and night_item is null`;
const COLS = `id, user_id, to_char(from_date, 'YYYY-MM-DD') as from_date, from_time, to_char(to_date, 'YYYY-MM-DD') as to_date, to_time, destination, country, purpose, nights, meals, refused, not (${OPEN}) as paid, case when not (${OPEN}) then day_amount end as day_amount, case when not (${OPEN}) then night_amount end as night_amount, nothing_due, md5(jsonb_build_array(from_date, from_time, to_date, to_time, destination, country, purpose, nights, meals)::text) as version`;
export type OwnedJourney = Journey & { userId: string };
const num = (n: string | number | null) => (n === null ? null : Number(n));
const toJourney = (r: Row): OwnedJourney => ({ id: r.id, userId: r.user_id, fromDate: r.from_date, fromTime: r.from_time, toDate: r.to_date, toTime: r.to_time, destination: r.destination, country: r.country, purpose: r.purpose, nights: r.nights, meals: r.meals, refused: r.refused, paid: r.paid, dayAmount: num(r.day_amount), nightAmount: num(r.night_amount), nothingDue: r.nothing_due, version: r.version });
const logged = (j: JourneyInput) => ({ from: startOf(j), to: endOf(j), nights: j.nights, meals: j.meals, abroad: !!j.country });

/** Journeys that touch these days, whatever month they belong to. */
export async function journeysDuring(db: DbClient, orgId: string, from: ISODate, to: ISODate): Promise<OwnedJourney[]> {
  const { rows } = await db.query<Row>(`select ${COLS} from zt_journeys where org_id = $1 and from_date <= $3 and ${LAST_DAY} >= $2 order by from_date, from_time, id`, [orgId, from, to]);
  return rows.map(toJourney);
}

/** Journeys that ended between these days: each belongs to the month in which it ended. */
export async function listJourneys(db: DbClient, orgId: string, from: ISODate, to: ISODate, userIds: string[] | null = null): Promise<OwnedJourney[]> {
  const { rows } = await db.query<Row>(`select ${COLS} from zt_journeys where org_id = $1 and ${LAST_DAY} between $2 and $3 and ($4::uuid[] is null or user_id = any($4::uuid[])) order by from_date, from_time, id`, [orgId, from, to, userIds]);
  return rows.map(toJourney);
}

export const saveJourneySchema = journeySchema.extend({ id: z.string().uuid().optional(), request: z.string().uuid().optional() });

/** A journey is entered or put right once it is over; one that was turned down is open again after a change. */
export async function saveJourney(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof saveJourneySchema>): Promise<Journey> {
  const now = new Date();
  const today = toISODate(now, s.org.time_zone);
  if (endOf(b) <= startOf(b)) throw new ApiError(400, tk('Das Ende der Dienstreise liegt vor dem Beginn.'));
  if (endOf(b) > `${today} ${toLocalTime(now, s.org.time_zone)}`) throw new ApiError(400, tk('Bitte erst eintragen, wenn die Dienstreise zu Ende ist.'));
  if (b.fromDate < firstTripDay(today)) throw new ApiError(400, tk('Die Dienstreise liegt mehr als ein Jahr zurück. Bitte melde dich dazu im Büro.'));
  if (nightsOf(b) > MAX_JOURNEY_DAYS) throw new ApiError(400, tk('Bitte trag eine so lange Dienstreise in Teilen ein, für jeden Monat einen. Endet ein Teil um 00:00 Uhr, zählt er noch zum Tag davor.'));
  if (b.nights > nightsOf(b)) throw new ApiError(400, tk('So viele Nächte hatte die Dienstreise nicht.'));
  const { startDate, endDate } = contractAt(userEmployment(s.user), b.fromDate);
  if ((startDate && b.fromDate < startDate) || (endDate && lastDay(b) > endDate)) throw new ApiError(400, tk('An diesem Tag gibt es für dich keinen Vertrag. Bitte prüfe das Datum.'));
  const meals = Object.fromEntries(Object.entries(b.meals).filter(([d]) => d >= b.fromDate && d <= lastDay(b)));
  const values = [b.fromDate, b.fromTime, b.toDate, b.toTime, b.destination, b.country, b.purpose, b.nights, JSON.stringify(meals)];
  return inTx(db, async (c) => {
    // two journeys at the same time would be paid twice: one form after the other
    await lockUsers(c, [s.user.id]);
    const there = b.id || !b.request ? null : (await c.query<Row>(`select ${COLS} from zt_journeys where user_id = $1 and request = $2`, [s.user.id, b.request])).rows[0];
    const id = b.id ?? there?.id;
    const before = id ? await ownJourney(c, s, id, !!there) : null;
    // the first answer got lost: the form may have been put right since
    if (there && before && same(before, { ...b, meals })) return before;
    if (before?.paid) throw paidAlready();
    const rules = journeyRules(s.org.settings);
    // whoever may enter journeys is decided by the company; what is there already can still be put right
    if (!before && (!rules.on || s.user.role === 'payroll')) throw new ApiError(403, tk('Dienstreisen werden in deinem Betrieb hier nicht eingetragen.'));
    if (b.nights > (before?.nights ?? 0) && !rules.night && !b.country) throw new ApiError(400, tk('Für Nächte gibt es in deinem Betrieb keine Pauschale.'));
    const { rows: clash } = await c.query<Row>(`select ${COLS} from zt_journeys where user_id = $1 and refused is null and id is distinct from $2::uuid and from_date <= $5::date and to_date >= $3::date and (from_date + from_time::time) < ($5::date + $6::time) and (to_date + to_time::time) > ($3::date + $4::time) limit 1`, [s.user.id, id ?? null, b.fromDate, b.fromTime, b.toDate, b.toTime]);
    if (clash[0]) throw new ApiError(409, tk('In dieser Zeit ist schon eine andere Dienstreise eingetragen.'));
    const { rows } = before
      ? await c.query<Row>(`update zt_journeys set from_date = $3, from_time = $4, to_date = $5, to_time = $6, destination = $7, country = $8, purpose = $9, nights = $10, meals = $11::jsonb, refused = null, nothing_due = false, updated_at = now() where user_id = $1 and id = $2 returning ${COLS}`, [s.user.id, id, ...values])
      : await c.query<Row>(`insert into zt_journeys (org_id, user_id, from_date, from_time, to_date, to_time, destination, country, purpose, nights, meals, request) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12) returning ${COLS}`, [s.org.id, s.user.id, ...values, b.request ?? null]);
    const saved = toJourney(rows[0]);
    await audit(c, actor, s.org.id, before ? 'journey.update' : 'journey.create', 'user', s.user.id, before && logged(before), logged(saved));
    return saved;
  });
}
const same = (a: JourneyInput, b: JourneyInput): boolean => (['fromDate', 'fromTime', 'toDate', 'toTime', 'destination', 'country', 'purpose', 'nights'] as const).every((k) => a[k] === b[k]) && JSON.stringify(Object.entries(a.meals).sort()) === JSON.stringify(Object.entries(b.meals).sort());
const paidAlready = () => new ApiError(409, tk('Die Dienstreise ist schon abgerechnet. Stimmt etwas nicht, melde dich bitte im Büro.'));

async function ownJourney(c: DbClient, s: Session, id: string, paidToo = false): Promise<Journey> {
  const { rows } = await c.query<Row>(`select ${COLS} from zt_journeys where user_id = $1 and id = $2 for update`, [s.user.id, id]);
  if (!rows[0]) throw new ApiError(404, tk('Diese Dienstreise gibt es nicht mehr.'));
  if (rows[0].paid && !paidToo) throw paidAlready();
  return toJourney(rows[0]);
}

export async function removeJourney(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  await inTx(db, async (c) => {
    const before = await ownJourney(c, s, id);
    await c.query(`delete from zt_journeys where id = $1`, [id]);
    await audit(c, actor, s.org.id, 'journey.delete', 'user', s.user.id, logged(before), null);
  });
}

export interface OpenJourney extends OwnedJourney {
  /** Null for one abroad: the office enters it. */
  worth: Worth | null;
  /** Another journey on one of its days, paid ones included. */
  shared: boolean;
  /** Off on days between leaving and coming back ("Urlaub ab 03.03.2026"). */
  absent: string | null;
}
/** What the office still has to decide on, by person. */
export interface OpenJourneys {
  userId: string;
  name: string;
  journeys: OpenJourney[];
  /** Has a contract in the month, so that it can be paid. */
  contract: boolean;
  /** Payroll gets something for the same thing already ("60,00 €"). */
  typed: string | null;
}
const isAllowance = (i: PayItem, r: JourneyRules) => !isCounted(i.allowance) && (/taggeld|tagesgeld|tagsatz|diäten|nächtigung|nachtgeld/i.test(i.label) || (!!i.code && [r.dayCode, r.nightCode].includes(i.code)));
/** Too short to be worth anything: nothing to decide on. */
const counts = (j: Journey, r: JourneyRules, tz: string) => !j.paid && !j.refused && !j.nothingDue && (!!j.country || totalOf(journeyWorth(j, r, tz)) > 0);

export async function openJourneys(db: DbClient, s: Session, year: number, month: number): Promise<{ people: OpenJourneys[]; /** With the person, who may put them right, or closed without paying. */ returned: Returned[]; /** Earlier months with open journeys ("2026-03"). */ earlier: string[]; /** There are any in the month, and in the year. */ log: { month: boolean; year: boolean } }> {
  const { org } = s;
  const tz = org.time_zone;
  const { from, to } = monthRange(year, month);
  const rules = journeyRules(org.settings);
  const all = await listJourneys(db, org.id, `${year - 1}-12-01`, `${year}-12-31`);
  const open = all.filter((j) => lastDay(j) >= from && lastDay(j) <= to && counts(j, rules, tz));
  const closed = all.filter((j) => lastDay(j) >= from && lastDay(j) <= to && (j.refused ? counts({ ...j, refused: null, nothingDue: false }, rules, tz) : j.nothingDue));
  const ids = [...new Set([...open, ...closed].map((j) => j.userId))];
  const [payable, items] = [new Set((await payableUsers(db, s, year, month)).map((u) => u.id)), await payItems(db, s, year, month)];
  const { rows: users } = await db.query<Pick<UserRow, 'id' | 'name'>>(`select id, name from zt_users where org_id = $1 and id = any($2::uuid[]) order by lower(name), id`, [org.id, ids]);
  users.sort(byName);
  const { rows: off } = await db.query<{ user_id: string; type: string; a: string; b: string }>(`select user_id, type, to_char(date_from, 'YYYY-MM-DD') as a, to_char(date_to, 'YYYY-MM-DD') as b from zt_absences where org_id = $1 and user_id = any($2::uuid[]) and status = 'approved' and deleted_at is null and not half_day and type <> 'training' and date_to >= $3 and date_from <= $4 order by date_from`, [org.id, ids, open.reduce((d, j) => (j.fromDate < d ? j.fromDate : d), from), to]);
  const { rows: before } = await db.query<Row>(`select ${COLS} from zt_journeys where org_id = $1 and ${LAST_DAY} < $2 and ${OPEN} and refused is null`, [org.id, from]);
  return {
    people: users.filter((u) => open.some((j) => j.userId === u.id)).map((u) => {
      const own = all.filter((j) => j.userId === u.id);
      const shared = sharedDays(own);
      const typed = items.filter((i) => i.userId === u.id && isAllowance(i, rules)).map((i) => fmtAmount(i.qty, i.unit));
      return {
        userId: u.id,
        name: u.name,
        journeys: open
          .filter((j) => j.userId === u.id)
          .map((j) => {
            const a = off.find((x) => x.user_id === u.id && x.a <= lastDay(j) && x.b >= j.fromDate);
            return { ...j, worth: journeyWorth(j, rules, tz), shared: [...eachDay(j.fromDate, lastDay(j))].some((d) => shared.has(d)), absent: a ? `${ABSENCE_LABELS[a.type]} ab ${fmtDate(a.a)}` : null };
          }),
        contract: payable.has(u.id),
        typed: typed.join(' und ') || null,
      };
    }),
    returned: closed.map((j) => ({ id: j.id, text: `${users.find((u) => u.id === j.userId)?.name ?? ''}, ${fmtDate(j.fromDate)}: ${j.destination}`, reason: j.refused ? `Grund: ${j.refused}` : 'Abgeschlossen, nichts zu zahlen', refused: j.refused })),
    earlier: [...new Set(before.map(toJourney).filter((j) => counts(j, rules, tz)).map((j) => lastDay(j).slice(0, 7)))].sort(),
    log: { month: all.some((j) => lastDay(j) >= from && lastDay(j) <= to), year: all.some((j) => lastDay(j) >= `${year}-01-01`) },
  };
}

/** A journey as it was looked at. */
const seen = z.object({ id: z.string().uuid(), version: z.string().max(40) });
const amount = z.number().min(0).max(100_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6);
export const payJourneysSchema = z.object({
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
  picks: z.array(z.object({ userId: z.string().uuid(), journeys: z.array(seen.extend({ day: amount, night: amount })).min(1).max(200) })).min(1).max(5000),
});

/** One item for the days and one for the nights, for each person and month, as long as the journeys are still those that were looked at. */
export async function payJourneys(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof payJourneysSchema>): Promise<{ count: number; /** How many items payroll gets. */ items: number; late: LateItems }> {
  const { from, to } = monthRange(b.year, b.month);
  const people = await payableUsers(db, s, b.year, b.month);
  if (b.picks.some((p) => !people.some((u) => u.id === p.userId))) throw new ApiError(400, 'Nicht jede der Personen hat in diesem Monat einen Vertrag. Bitte die Seite neu laden.');
  const made = await inTx(db, async (c) => {
    await lockPayItems(c, s.org.id);
    const { rows: org } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 for share`, [s.org.id]);
    const rules = journeyRules(org[0].settings);
    const made: string[] = [];
    for (const p of b.picks) {
      const known = new Map(p.journeys.map((j) => [j.id, j]));
      const { rows } = await c.query<Row>(`select ${COLS} from zt_journeys where org_id = $1 and user_id = $2 and id = any($3::uuid[]) and ${LAST_DAY} between $4 and $5 and ${OPEN} and refused is null and not nothing_due order by id for update`, [s.org.id, p.userId, [...known.keys()], from, to]);
      const journeys = rows.map(toJourney).map((j) => ({ ...j, seen: known.get(j.id)!, worth: journeyWorth(j, rules, org[0].time_zone) }));
      // at home the rates decide, abroad what the office entered
      if (journeys.length !== p.journeys.length || journeys.some((j) => j.version !== j.seen.version || (j.worth && (j.worth.day !== j.seen.day || j.worth.night !== j.seen.night)))) throw new ApiError(409, 'Die Dienstreisen oder Sätze haben sich inzwischen geändert. Bitte noch einmal ansehen.');
      const add = async (part: 'day' | 'night', label: string, code: string): Promise<string | null> => {
        const qty = Math.round(journeys.reduce((n, j) => n + j.seen[part] * 100, 0)) / 100;
        if (!qty) return null;
        const item = { label, code, qty, unit: 'eur' as const, allowance: JOURNEY_ITEMS };
        const { rows: saved } = await insertPayItem(c, s, p.userId, b.year, b.month, item);
        await audit(c, actor, s.org.id, 'pay_item.create', 'user', p.userId, null, { year: b.year, month: b.month, ...item, journeys: journeys.length });
        made.push(String(saved[0].id));
        return String(saved[0].id);
      };
      if (!journeys.some((j) => j.seen.day + j.seen.night)) {
        // abroad, and nothing is due: without an item to take out again, a change by the person opens it
        await c.query(`update zt_journeys set nothing_due = true where id = any($1::uuid[])`, [journeys.map((j) => j.id)]);
        await audit(c, actor, s.org.id, 'journey.nothing', 'user', p.userId, null, { year: b.year, month: b.month, journeys: journeys.length });
        continue;
      }
      const [day, night] = [await add('day', 'Taggeld', rules.dayCode), await add('night', 'Nächtigungsgeld', rules.nightCode)];
      await c.query(`update zt_journeys j set day_item = $2, night_item = $3, day_amount = x.day, night_amount = x.night from jsonb_to_recordset($1::jsonb) as x(id uuid, day numeric, night numeric) where j.id = x.id`, [JSON.stringify(journeys.map((j) => ({ id: j.id, day: j.seen.day, night: j.seen.night }))), day, night]);
    }
    return made;
  });
  return { count: b.picks.length, items: made.length, late: made.length ? await lateItems(db, s, b.year, b.month, made) : null };
}

export const refuseJourneySchema = seen.extend({ reason: z.string().trim().min(1).max(300) });
/** Turned down; the person reads why and can put it right. */
export async function refuseJourney(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof refuseJourneySchema>): Promise<{ told: boolean }> {
  const journey = await inTx(db, async (c) => {
    const { rows } = await c.query<Row>(`select ${COLS} from zt_journeys where org_id = $1 and id = $2 and ${OPEN} and refused is null for update`, [s.org.id, b.id]);
    if (rows[0]?.version !== b.version) throw new ApiError(409, 'Die Dienstreise wurde inzwischen geändert. Bitte noch einmal ansehen.');
    await c.query(`update zt_journeys set refused = $2, updated_at = now() where id = $1`, [b.id, b.reason]);
    return toJourney(rows[0]);
  });
  await audit(db, actor, s.org.id, 'journey.refuse', 'user', journey.userId, logged(journey), { reason: b.reason });
  const { rows: users } = await db.query<UserRow>(`select * from zt_users where id = $1`, [journey.userId]);
  if (!users[0]?.active || !users[0].email || journey.userId === s.user.id) return { told: journey.userId === s.user.id };
  const sent = await mailPerson(
    s.org,
    users[0],
    'journey_refused',
    (t) => ({
      subject: `${t('Eine Dienstreise wurde nicht übernommen')} – ${s.org.name}`,
      title: t('Eine Dienstreise wurde nicht übernommen'),
      text: [hello(users[0].name, t), t('{name} hat deine Dienstreise vom {date} nach {place} nicht übernommen:', { name: s.user.name, date: fmtDate(journey.fromDate, {}, t), place: journey.destination }), `„${b.reason}“`, t('Du kannst die Dienstreise unter „Dienstreisen“ richtigstellen, dann wird sie noch einmal geprüft.')].join('\n\n'),
      button: t('Dienstreise ansehen'),
    }),
    { link: `${env.appUrl}/app/dienstreisen?m=${journey.toDate.slice(0, 7)}`, replyTo: s.user.email ?? undefined },
  ).catch(() => ({ ok: false }));
  return { told: sent.ok };
}

export const reopenJourneySchema = z.object({ id: z.string().uuid(), /** The reason that stood there; null for one that was closed. */ refused: z.string().nullable() });
/** Given back, or closed without paying, by mistake: open again. */
export async function reopenJourney(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof reopenJourneySchema>): Promise<void> {
  await inTx(db, async (c) => {
    const { rows: found } = await c.query<Row>(`select ${COLS} from zt_journeys where org_id = $1 and id = $2`, [s.org.id, b.id]);
    if (found[0]) await lockUsers(c, [found[0].user_id]);
    // the person may have entered it anew in the meantime
    const { rows: clash } = await c.query<Row>(`select ${COLS} from zt_journeys x where x.org_id = $1 and x.id <> $2 and x.refused is null and exists (select 1 from zt_journeys j where j.id = $2 and j.user_id = x.user_id and j.refused is not null and (x.from_date + x.from_time::time) < (j.to_date + j.to_time::time) and (x.to_date + x.to_time::time) > (j.from_date + j.from_time::time)) limit 1`, [s.org.id, b.id]);
    if (clash[0]) throw new ApiError(409, `In dieser Zeit ist inzwischen eine andere Dienstreise eingetragen: ${toJourney(clash[0]).destination}, ab ${fmtDate(toJourney(clash[0]).fromDate)}. Beide zusammen gehen nicht.`);
    const { rows } = await c.query<Row>(`update zt_journeys set refused = null, nothing_due = false, updated_at = now() where org_id = $1 and id = $2 and refused is not distinct from $3::text and (refused is not null or nothing_due) returning ${COLS}`, [s.org.id, b.id, b.refused]);
    if (!rows[0]) throw new ApiError(409, 'An der Dienstreise hat sich inzwischen etwas geändert. Bitte die Seite neu laden.');
    await audit(c, actor, s.org.id, 'journey.reopen', 'user', rows[0].user_id, null, logged(toJourney(rows[0])));
  });
}

export const saveJourneyRulesSchema = journeyRulesSchema;
export async function saveJourneyRules(db: Db, s: Session, actor: AuditActor, rules: JourneyRules): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query<Pick<OrgRow, 'settings'>>(`select settings from zt_orgs where id = $1 for update`, [s.org.id]);
    await c.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('journeys', $2::jsonb), updated_at = now() where id = $1`, [s.org.id, JSON.stringify(rules)]);
    await audit(c, actor, s.org.id, 'org.journeys', 'org', s.org.id, { journeys: journeyRules(rows[0].settings) }, { journeys: rules });
  });
}
