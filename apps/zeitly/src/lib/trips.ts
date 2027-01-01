import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { fmtAmount, isCounted, TRIP_ITEMS } from '@/domain/pay-items';
import { contractAt } from '@/domain/stays';
import { monthRange, toISODate } from '@/domain/time';
import { beyondYear, firstTripDay, kmOf, sumOf, routeOf, tripAmount, tripRules, tripRulesSchema, tripSchema, twice, VEHICLES, type Trip, type TripInput, type TripRules, type Vehicle } from '@/domain/trips';
import type { ISODate } from '@/domain/types';
import { tk } from '@/i18n/core';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { env } from './env';
import { fmtDate } from './format';
import { inTx } from './locks';
import { hello, mailPerson } from './mail-person';
import { userEmployment, type OrgRow, type UserRow } from './org';
import { insertPayItem, lateItems, lockPayItems, payableUsers, payItems, type LateItems, type PayItem, type Returned } from './pay-items';

interface Row {
  id: string;
  user_id: string;
  date: string;
  origin: string;
  destination: string;
  round_trip: boolean;
  purpose: string;
  vehicle: Vehicle;
  km: string | number;
  passengers: number;
  odometer: number | null;
  refused: string | null;
  paid: boolean;
  amount: string | number | null;
  version: string;
}
const COLS = `id, user_id, to_char(date, 'YYYY-MM-DD') as date, origin, destination, round_trip, purpose, vehicle, km, passengers, odometer, refused, pay_item is not null as paid, case when pay_item is not null then amount end as amount, md5(jsonb_build_array(date, origin, destination, round_trip, purpose, vehicle, km, passengers, odometer)::text) as version`;
const toTrip = (r: Row): Trip & { userId: string } => ({ id: r.id, userId: r.user_id, date: r.date, origin: r.origin, destination: r.destination, roundTrip: r.round_trip, purpose: r.purpose, vehicle: r.vehicle, km: Number(r.km), passengers: r.passengers, odometer: r.odometer, refused: r.refused, paid: r.paid, amount: r.amount === null ? null : Number(r.amount), version: r.version });
const logged = (t: TripInput) => ({ date: t.date, km: t.km, vehicle: t.vehicle, passengers: t.passengers });

/** Trips of these people, or of everybody, in the order they were made. */
export async function listTrips(db: DbClient, orgId: string, from: ISODate, to: ISODate, userIds: string[] | null = null): Promise<Array<Trip & { userId: string }>> {
  const { rows } = await db.query<Row>(`select ${COLS} from zt_trips where org_id = $1 and date between $2 and $3 and ($4::uuid[] is null or user_id = any($4::uuid[])) order by date, odometer nulls last, created_at, id`, [orgId, from, to, userIds]);
  return rows.map(toTrip);
}

export const saveTripSchema = tripSchema.extend({ id: z.string().uuid().optional(), request: z.string().uuid().optional() });

/** What people enter for themselves, or change as long as it is not paid. */
export async function saveTrip(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof saveTripSchema>): Promise<Trip> {
  const today = toISODate(new Date(), s.org.time_zone);
  if (b.date > today) throw new ApiError(400, tk('Bitte erst eintragen, wenn die Fahrt gemacht ist.'));
  if (b.date < firstTripDay(today)) throw new ApiError(400, tk('Die Fahrt liegt mehr als ein Jahr zurück. Bitte melde dich dazu im Büro.'));
  const { startDate, endDate } = contractAt(userEmployment(s.user), b.date);
  if ((startDate && b.date < startDate) || (endDate && b.date > endDate)) throw new ApiError(400, tk('An diesem Tag gibt es für dich keinen Vertrag. Bitte prüfe das Datum.'));
  const values = [b.date, b.origin, b.destination, b.roundTrip, b.purpose, b.vehicle, b.km, b.vehicle === 'car' ? b.passengers : 0, b.vehicle === 'bike' ? null : b.odometer];
  return inTx(db, async (c) => {
    const change = async (id: string) => {
      const before = await ownTrip(c, s, id);
      const { rows } = await c.query<Row>(`update zt_trips set date = $3, origin = $4, destination = $5, round_trip = $6, purpose = $7, vehicle = $8, km = $9, passengers = $10, odometer = $11, refused = null, updated_at = now() where user_id = $1 and id = $2 returning ${COLS}`, [s.user.id, id, ...values]);
      await audit(c, actor, s.org.id, 'trip.update', 'user', s.user.id, logged(before), logged(toTrip(rows[0])));
      return toTrip(rows[0]);
    };
    if (b.id) return change(b.id);
    if (s.user.role === 'payroll') throw new ApiError(403, tk('Fahrten werden in deinem Betrieb hier nicht eingetragen.'));
    // whoever may enter trips is decided by the company; what is there already can still be put right
    const rules = tripRules(s.org.settings);
    if (!rules.on || !rules[b.vehicle]) throw new ApiError(403, tk('Fahrten werden in deinem Betrieb hier nicht eingetragen.'));
    const { rows } = await c.query<Row>(`insert into zt_trips (org_id, user_id, date, origin, destination, round_trip, purpose, vehicle, km, passengers, odometer, request) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict (user_id, request) do nothing returning ${COLS}`, [s.org.id, s.user.id, ...values, b.request ?? null]);
    if (!rows[0]) {
      // the first answer got lost: the form may have been put right since
      const there = toTrip((await c.query<Row>(`select ${COLS} from zt_trips where user_id = $1 and request = $2`, [s.user.id, b.request])).rows[0]);
      const same = [there.date, there.origin, there.destination, there.roundTrip, there.purpose, there.vehicle, there.km, there.passengers, there.odometer].every((v, i) => v === values[i]);
      return same ? there : change(there.id);
    }
    await audit(c, actor, s.org.id, 'trip.create', 'user', s.user.id, null, logged(toTrip(rows[0])));
    return toTrip(rows[0]);
  });
}

async function ownTrip(c: DbClient, s: Session, id: string): Promise<Trip> {
  const { rows } = await c.query<Row>(`select ${COLS} from zt_trips where user_id = $1 and id = $2 for update`, [s.user.id, id]);
  if (!rows[0]) throw new ApiError(404, tk('Diese Fahrt gibt es nicht mehr.'));
  if (rows[0].paid) throw new ApiError(409, tk('Die Fahrt ist schon abgerechnet. Stimmt etwas nicht, melde dich bitte im Büro.'));
  return toTrip(rows[0]);
}

export async function removeTrip(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  await inTx(db, async (c) => {
    const before = await ownTrip(c, s, id);
    await c.query(`delete from zt_trips where id = $1`, [id]);
    await audit(c, actor, s.org.id, 'trip.delete', 'user', s.user.id, logged(before), null);
  });
}

/** What the office still has to decide on: the open trips of a month, by person. */
export interface OpenTrips {
  userId: string;
  name: string;
  trips: Trip[];
  km: number;
  amount: number;
  /** More kilometres this year than are free of tax. */
  beyond: Array<'motor' | 'bike'>;
  /** Trips that also stand there a second time, paid ones included. */
  twice: string[];
  /** Has a contract in the month, so that it can be paid. */
  contract: boolean;
  /** Payroll gets something for the same thing already ("50,00 €"). */
  typed: string | null;
}
/** Mileage allowance that does not come from trips, whatever it was called. */
const isMileage = (i: PayItem, code: string) => !isCounted(i.allowance) && (i.unit === 'km' || /kilometer|km-geld/i.test(i.label) || (!!code && i.code === code));
export async function openTrips(db: DbClient, s: Session, year: number, month: number): Promise<{ people: OpenTrips[]; /** With the person, who may put them right. */ returned: Returned[]; /** Earlier months with open trips ("2026-03"). */ earlier: string[]; /** There is a logbook for the month, and for the year. */ log: { month: boolean; year: boolean } }> {
  const { org } = s;
  const { from, to } = monthRange(year, month);
  const rules = tripRules(org.settings);
  const whole = await listTrips(db, org.id, `${year}-01-01`, `${year}-12-31`);
  const all = whole.filter((t) => t.date <= to);
  // a vehicle for which nothing is paid has nothing to decide on
  const worth = (Object.keys(VEHICLES) as Vehicle[]).filter((v) => rules[v] > 0);
  const open = all.filter((t) => t.date >= from && !t.paid && !t.refused && worth.includes(t.vehicle));
  const refused = all.filter((t) => t.date >= from && t.refused && worth.includes(t.vehicle));
  const [payable, items] = [new Set((await payableUsers(db, s, year, month)).map((u) => u.id)), await payItems(db, s, year, month)];
  const { rows: users } = await db.query<Pick<UserRow, 'id' | 'name'>>(`select id, name from zt_users where org_id = $1 and id = any($2::uuid[]) order by lower(name), id`, [org.id, [...new Set([...open, ...refused].map((t) => t.userId))]]);
  users.sort(byName);
  const { rows: earlier } = await db.query<{ m: string }>(`select distinct to_char(date, 'YYYY-MM') as m from zt_trips where org_id = $1 and date < $2 and pay_item is null and refused is null and vehicle = any($3::text[]) order by m`, [org.id, from, worth]);
  return {
    people: users.filter((u) => open.some((t) => t.userId === u.id)).map((u) => {
      const trips = open.filter((t) => t.userId === u.id);
      const again = twice(all.filter((t) => t.userId === u.id && !t.refused));
      const typed = items.filter((i) => i.userId === u.id && isMileage(i, rules.code)).map((i) => fmtAmount(i.qty, i.unit));
      return { userId: u.id, name: u.name, trips, km: kmOf(trips), amount: sumOf(trips, rules), beyond: beyondYear(all.filter((t) => t.userId === u.id)), twice: trips.filter((t) => again.has(t.id)).map((t) => t.id), contract: payable.has(u.id), typed: typed.join(' und ') || null };
    }),
    returned: refused.map((t) => ({ id: t.id, text: `${users.find((u) => u.id === t.userId)?.name ?? ''}, ${fmtDate(t.date)}: ${routeOf(t)}`, reason: `Grund: ${t.refused}`, refused: t.refused })),
    earlier: earlier.map((r) => r.m),
    log: { month: all.some((t) => t.date >= from), year: whole.length > 0 },
  };
}

/** A trip as it was looked at. */
const seen = z.object({ id: z.string().uuid(), version: z.string().max(40) });
export const payTripsSchema = z.object({
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
  picks: z.array(z.object({ userId: z.string().uuid(), trips: z.array(seen).min(1).max(1000), amount: z.number() })).min(1).max(5000),
});

/** One item for payroll for each person and month, as long as the trips are still those that were looked at. */
export async function payTrips(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof payTripsSchema>): Promise<{ count: number; late: LateItems }> {
  const { from, to } = monthRange(b.year, b.month);
  const people = await payableUsers(db, s, b.year, b.month);
  if (b.picks.some((p) => !people.some((u) => u.id === p.userId))) throw new ApiError(400, 'Nicht jede der Personen hat in diesem Monat einen Vertrag. Bitte die Seite neu laden.');
  const made = await inTx(db, async (c) => {
    await lockPayItems(c, s.org.id);
    const { rows: org } = await c.query<OrgRow>(`select * from zt_orgs where id = $1 for share`, [s.org.id]);
    const rules = tripRules(org[0].settings);
    const made: string[] = [];
    for (const p of b.picks) {
      const known = new Map(p.trips.map((t) => [t.id, t.version]));
      const { rows } = await c.query<Row>(`select ${COLS} from zt_trips where org_id = $1 and user_id = $2 and id = any($3::uuid[]) and date between $4 and $5 and pay_item is null and refused is null order by id for update`, [s.org.id, p.userId, [...known.keys()], from, to]);
      const trips = rows.map(toTrip);
      const qty = sumOf(trips, rules);
      if (trips.length !== known.size || trips.some((t) => t.version !== known.get(t.id)) || qty !== p.amount || !qty) throw new ApiError(409, 'Die Fahrten oder Sätze haben sich inzwischen geändert. Bitte noch einmal ansehen.');
      const item = { label: 'Kilometergeld', code: rules.code, qty, unit: 'eur' as const, allowance: TRIP_ITEMS };
      const { rows: saved } = await insertPayItem(c, s, p.userId, b.year, b.month, item);
      await c.query(`update zt_trips t set pay_item = $2, amount = x.amount from jsonb_to_recordset($1::jsonb) as x(id uuid, amount numeric) where t.id = x.id`, [JSON.stringify(trips.map((t) => ({ id: t.id, amount: tripAmount(t, rules) }))), saved[0].id]);
      await audit(c, actor, s.org.id, 'pay_item.create', 'user', p.userId, null, { year: b.year, month: b.month, ...item, trips: trips.length, km: kmOf(trips) });
      made.push(String(saved[0].id));
    }
    return made;
  });
  return { count: made.length, late: await lateItems(db, s, b.year, b.month, made) };
}

export const refuseTripSchema = seen.extend({ reason: z.string().trim().min(1).max(300) });
/** Turned down; the person reads why and can put it right. */
export async function refuseTrip(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof refuseTripSchema>): Promise<{ told: boolean }> {
  const trip = await inTx(db, async (c) => {
    const { rows } = await c.query<Row>(`select ${COLS} from zt_trips where org_id = $1 and id = $2 and pay_item is null and refused is null for update`, [s.org.id, b.id]);
    if (rows[0]?.version !== b.version) throw new ApiError(409, 'Die Fahrt wurde inzwischen geändert. Bitte noch einmal ansehen.');
    await c.query(`update zt_trips set refused = $2, updated_at = now() where id = $1`, [b.id, b.reason]);
    return toTrip(rows[0]);
  });
  await audit(db, actor, s.org.id, 'trip.refuse', 'user', trip.userId, logged(trip), { reason: b.reason });
  const { rows: users } = await db.query<UserRow>(`select * from zt_users where id = $1`, [trip.userId]);
  if (!users[0]?.active || !users[0].email || trip.userId === s.user.id) return { told: trip.userId === s.user.id };
  const sent = await mailPerson(
    s.org,
    users[0],
    'trip_refused',
    (t) => ({
      subject: `${t('Eine Fahrt wurde nicht übernommen')} – ${s.org.name}`,
      title: t('Eine Fahrt wurde nicht übernommen'),
      text: [hello(users[0].name, t), t('{name} hat deine Fahrt vom {date} nach {place} nicht übernommen:', { name: s.user.name, date: fmtDate(trip.date, {}, t), place: trip.destination }), `„${b.reason}“`, t('Du kannst die Fahrt unter „Fahrten“ richtigstellen, dann wird sie noch einmal geprüft.')].join('\n\n'),
      button: t('Fahrt ansehen'),
    }),
    { link: `${env.appUrl}/app/fahrten?m=${trip.date.slice(0, 7)}`, replyTo: s.user.email ?? undefined },
  ).catch(() => ({ ok: false }));
  return { told: sent.ok };
}

export const reopenTripSchema = z.object({ id: z.string().uuid(), /** The reason that stood there; null for one that was closed. */ refused: z.string().nullable() });
/** Given back by mistake: open again. */
export async function reopenTrip(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof reopenTripSchema>): Promise<void> {
  const { rows } = await db.query<Row>(`update zt_trips set refused = null, updated_at = now() where org_id = $1 and id = $2 and refused = $3 returning ${COLS}`, [s.org.id, b.id, b.refused]);
  if (!rows[0]) throw new ApiError(409, 'An der Fahrt hat sich inzwischen etwas geändert. Bitte die Seite neu laden.');
  await audit(db, actor, s.org.id, 'trip.reopen', 'user', rows[0].user_id, null, logged(toTrip(rows[0])));
}

export const saveTripRulesSchema = tripRulesSchema;
export async function saveTripRules(db: Db, s: Session, actor: AuditActor, rules: TripRules): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query<Pick<OrgRow, 'settings'>>(`select settings from zt_orgs where id = $1 for update`, [s.org.id]);
    await c.query(`update zt_orgs set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('trips', $2::jsonb), updated_at = now() where id = $1`, [s.org.id, JSON.stringify(rules)]);
    await audit(c, actor, s.org.id, 'org.trips', 'org', s.org.id, { trips: tripRules(rows[0].settings) }, { trips: rules });
  });
}
