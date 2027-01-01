import { callName } from '@/domain/names';
import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { dateHints, dateText, DATE_KINDS, leadOf, probationEnd, reckonedFrom, settledBy, type ContractDate, type DateKind, type Probation } from '@/domain/contract-dates';
import { holidayMap } from '@/domain/holidays';
import { addDays, isoWeekday, toISODate } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { env } from './env';
import { fmtDate } from './format';
import { mailTo } from './mail';
import { orgRules, type OrgRow, type UserRow } from './org';
import { visibleUsers } from './repo';
import { inTx, lockUsers } from './locks';
import { forLog } from './own-details';
import { leadsOf } from './team';
import { trialOf } from './trial';
import { keepYouthRecord } from './youth-register';

const day = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d, 'Bitte das Datum prüfen.');
export const newDateSchema = z.object({ kind: z.enum(['probation', 'fixed_term']), due: day });
export const contractDateSchema = z.object({
  id: z.string().uuid().optional(),
  userId: z.string().uuid(),
  kind: z.enum(DATE_KINDS),
  label: z.string().trim().max(80).optional(),
  due: day,
  lead: z.number().int().min(0).max(366),
});

interface Row {
  id: string;
  user_id: string;
  kind: DateKind;
  label: string | null;
  due: string;
  remind_on: string;
  done: boolean;
}
const COLS = `id, user_id, kind, label, due::text, remind_on::text, done_at is not null as done`;
const toDate = (r: Row): ContractDate => ({ id: r.id, userId: r.user_id, kind: r.kind, label: r.label, due: r.due, remindOn: r.remind_on, done: r.done });

export async function listContractDates(db: DbClient, orgId: string, userIds?: string[]): Promise<ContractDate[]> {
  const { rows } = await db.query<Row>(`select ${COLS} from zt_contract_dates where org_id = $1 and ($2::uuid[] is null or user_id = any($2::uuid[])) order by done_at is not null, due, created_at`, [orgId, userIds ?? null]);
  return rows.map(toDate);
}

/** Admins look after everybody's contract but their own. */
export const keepsDatesOf = (viewer: UserRow, userId: string): boolean => hasRole(viewer, 'admin') && (viewer.role === 'owner' || viewer.id !== userId);
const assertKeeps = (s: Session, userId: string) => {
  if (!keepsDatesOf(s.user, userId)) throw new ApiError(403, 'Um deinen eigenen Vertrag kümmert sich jemand anderer.');
};
async function dateFor(db: DbClient, s: Session, id: string): Promise<{ user_id: string } | null> {
  const { rows } = await db.query<{ user_id: string }>(`select user_id from zt_contract_dates where org_id = $1 and id = $2`, [s.org.id, id]);
  if (rows[0]) assertKeeps(s, rows[0].user_id);
  return rows[0] ?? null;
}

const ADD = `insert into zt_contract_dates (org_id, user_id, kind, label, due, remind_on, reckoned) values ($1,$2,$3,$4,$5::date,$6::date,$7)`;
// what is about a person stays out of the log, except which day it is
const logged = (kind: string, due: string) => ({ kind, due });
const beforeStart = (due: ISODate, start: ISODate | null | undefined) => {
  if (start && due < start) throw new ApiError(400, `Dieser Tag liegt vor dem Eintritt am ${fmtDate(start)}. Bitte das Datum prüfen.`);
};

/** With somebody new, in the same step. */
export async function addDates(c: DbClient, org: OrgRow, actor: AuditActor, u: UserRow, dates: Array<z.infer<typeof newDateSchema>>): Promise<void> {
  const today = toISODate(new Date(), org.time_zone);
  for (const d of dates.filter((x, i) => x.due >= today && dates.findIndex((y) => y.kind === x.kind) === i)) {
    beforeStart(d.due, u.employment?.startDate);
    const reckoned = d.kind === 'probation' ? reckonedFrom(u.employment?.startDate, d.due) : null;
    await c.query(ADD, [org.id, u.id, d.kind, null, d.due, addDays(d.due, -leadOf(d.kind, reckoned)), reckoned]);
    await audit(c, actor, org.id, 'contract_date.set', 'user', u.id, null, logged(d.kind, d.due));
  }
}

export async function saveContractDate(db: Db, s: Session, actor: AuditActor, b: z.infer<typeof contractDateSchema>): Promise<void> {
  assertKeeps(s, b.userId);
  if (b.kind === 'other' && !b.label) throw new ApiError(400, 'Bitte angeben, woran erinnert werden soll.');
  if (b.due < toISODate(new Date(), s.org.time_zone)) throw new ApiError(400, 'Dieser Tag ist schon vorbei. Bitte das Datum prüfen.');
  const { rows: people } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = $2 and deleted_at is null and role <> 'payroll'`, [s.org.id, b.userId]);
  const u = people[0];
  if (!u) throw new ApiError(404, 'Person nicht gefunden.');
  if (b.kind !== 'other') beforeStart(b.due, u.employment?.startDate);
  const values = [s.org.id, b.userId, b.kind, b.kind === 'other' ? b.label! : null, b.due, addDays(b.due, -b.lead), b.kind === 'probation' ? reckonedFrom(u.employment?.startDate, b.due) : null];
  if (b.id) {
    // a reminder for another day, or one that is put off, comes once more; without a first day the length stays known
    const { rows } = await db.query<{ id: string }>(
      `update zt_contract_dates set label = $4, due = $5::date, remind_on = $6::date, reckoned = case when due = $5::date then coalesce($7, reckoned) else $7 end, told_to = case when due <> $5::date or (remind_on < $6::date and $6::date > $9::date) then '{}' else told_to end
        where org_id = $1 and user_id = $2 and kind = $3 and id = $8 and done_at is null returning id`,
      [...values, b.id, toISODate(new Date(), s.org.time_zone)],
    );
    if (!rows.length) throw new ApiError(404, 'Dieser Termin ist nicht mehr offen. Bitte die Seite neu laden.');
  } else
    await db.query(ADD, values).catch((e: { code?: string }) => {
      if (e.code === '23505') throw new ApiError(409, 'Dafür ist schon ein Termin eingetragen. Bitte die Seite neu laden und ihn ändern.');
      throw e;
    });
  await audit(db, actor, s.org.id, 'contract_date.set', 'user', b.userId, null, logged(b.kind, b.due));
}

export async function closeContractDate(db: Db, s: Session, actor: AuditActor, id: string, done: boolean): Promise<void> {
  if (!(await dateFor(db, s, id))) throw new ApiError(404, 'Diesen Termin gibt es nicht mehr.');
  const { rows } = await db
    .query<{ user_id: string; kind: string; due: string }>(`update zt_contract_dates set done_at = case when $3 then now() end where org_id = $1 and id = $2 and (done_at is null) = $3 returning user_id, kind, due::text`, [s.org.id, id, done])
    .catch((e: { code?: string }) => {
      if (e.code === '23505') throw new ApiError(409, 'Dafür ist schon ein neuer Termin eingetragen.');
      throw e;
    });
  if (rows[0]) await audit(db, actor, s.org.id, done ? 'contract_date.done' : 'contract_date.reopen', 'user', rows[0].user_id, null, logged(rows[0].kind, rows[0].due));
}
/** People leave when their term ends: the last day of it becomes their last day of work. Whoever has one already keeps it. */
export async function leaveWithTerm(db: Db, s: Session, actor: AuditActor, ids: string[]): Promise<number> {
  const { rows: terms } = await db.query<{ id: string; user_id: string }>(`select id, user_id from zt_contract_dates where org_id = $1 and id = any($2::uuid[]) and kind = 'fixed_term' and done_at is null`, [s.org.id, ids]);
  for (const t of terms) assertKeeps(s, t.user_id);
  return inTx(db, async (c) => {
    await lockUsers(c, terms.map((t) => t.user_id));
    let done = 0;
    for (const t of terms) {
      const { rows } = await c.query<UserRow & { due: string }>(
        `select u.*, d.due::text as due from zt_users u join zt_contract_dates d on d.user_id = u.id where d.id = $1 and d.done_at is null and u.org_id = $2 and u.deleted_at is null and u.employment->>'endDate' is null for update of u`,
        [t.id, s.org.id],
      );
      if (!rows[0]) continue;
      const { due, ...before } = rows[0];
      if (before.role === 'owner' && s.user.role !== 'owner') {
        if (terms.length === 1) throw new ApiError(403, 'Inhaber-Konten können nur von Inhaber:innen geändert werden.');
        continue;
      }
      beforeStart(due, before.employment?.startDate);
      const saved = await c.query<UserRow>(`update zt_users set employment = coalesce(employment, '{}'::jsonb) || jsonb_build_object('endDate', $2::text), updated_at = now() where id = $1 returning *`, [before.id, due]);
      await keepYouthRecord(c, s.org, before, saved.rows[0]);
      await audit(c, actor, s.org.id, 'user.update', 'user', before.id, forLog(before), forLog(saved.rows[0]));
      done++;
    }
    return done;
  });
}
export async function dropContractDate(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  if (!(await dateFor(db, s, id))) return;
  const { rows } = await db.query<{ user_id: string; kind: string; due: string }>(`delete from zt_contract_dates where org_id = $1 and id = $2 returning user_id, kind, due::text`, [s.org.id, id]);
  if (rows[0]) await audit(db, actor, s.org.id, 'contract_date.delete', 'user', rows[0].user_id, logged(rows[0].kind, rows[0].due), null);
}

/** Somebody starts on another day than planned: the end of a trial period counted from it goes along. */
export async function moveProbation(c: DbClient, org: OrgRow, actor: AuditActor, userId: string, start: ISODate | null | undefined): Promise<void> {
  if (!start) return;
  const { rows } = await c.query<{ id: string; due: string; lead: number; reckoned: Probation }>(`select id, due::text, due - remind_on as lead, reckoned from zt_contract_dates where user_id = $1 and kind = 'probation' and done_at is null and reckoned is not null`, [userId]);
  const [old] = rows;
  const due = old && probationEnd(start, old.reckoned);
  if (!due || due === old.due) return;
  // corrected to a day long ago: there is nothing left to think of
  if (due < toISODate(new Date(), org.time_zone)) await c.query(`delete from zt_contract_dates where id = $1`, [old.id]);
  else await c.query(`update zt_contract_dates set due = $2::date, remind_on = $3::date, told_to = '{}' where id = $1`, [old.id, due, addDays(due, -old.lead)]);
  const gone = due < toISODate(new Date(), org.time_zone);
  await audit(c, actor, org.id, gone ? 'contract_date.delete' : 'contract_date.set', 'user', userId, logged('probation', old.due), gone ? null : logged('probation', due));
}

/** Somebody who only does payroll has none; the log says what there was. */
export async function dropDatesOf(c: DbClient, org: OrgRow, actor: AuditActor, userId: string): Promise<void> {
  const { rows } = await c.query<{ kind: string; due: string }>(`delete from zt_contract_dates where org_id = $1 and user_id = $2 returning kind, due::text`, [org.id, userId]);
  for (const r of rows) await audit(c, actor, org.id, 'contract_date.delete', 'user', userId, logged(r.kind, r.due), null);
}

export interface DateAhead extends ContractDate {
  name: string;
  /** No last day of work is entered yet. */
  stays: boolean;
}
/** Trial periods and terms of those who are there and stay beyond them; other days also of people who have left. */
const matters = (d: Pick<ContractDate, 'kind' | 'due'>, u: UserRow, today: ISODate): boolean => u.role !== 'payroll' && (d.kind === 'other' || u.active) && !settledBy(d, u.employment?.endDate, today);

/** What has to be thought of now. Whoever leads a team sees the trial periods and fixed terms in it, the rest is for admins. */
export async function datesAhead(db: DbClient, s: Session, today: ISODate): Promise<DateAhead[]> {
  const admin = hasRole(s.user, 'admin');
  const people = new Map((await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => (admin ? keepsDatesOf(s.user, u.id) : u.id !== s.user.id)).map((u) => [u.id, u]));
  const { rows } = await db.query<Row>(`select ${COLS} from zt_contract_dates where org_id = $1 and done_at is null and remind_on <= $2::date and user_id = any($3::uuid[]) and ($4 or kind <> 'other') order by due, created_at`, [s.org.id, today, [...people.keys()], admin]);
  return rows.map((r) => ({ ...toDate(r), name: people.get(r.user_id)!.name, stays: !people.get(r.user_id)!.employment?.endDate })).filter((d) => matters(d, people.get(d.userId)!, today));
}

/** Terms without a last day of work, by the day they end. */
export function termsByDay(dates: DateAhead[]): Array<[ISODate, DateAhead[]]> {
  const open = dates.filter((d) => d.kind === 'fixed_term' && d.stays);
  return [...new Set(open.map((d) => d.due))].map((due) => [due, open.filter((d) => d.due === due)]);
}

/** A day that came and went over a weekend is still told. */
const LATE_DAYS = 4;
/** On the morning of a working day: once by mail to each admin and to whoever leads the person. Who could not be reached is tried again. */
export async function mailContractDates(db: DbClient): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  const day = toISODate(new Date(), 'UTC');
  const { rows: orgs } = await db.query<OrgRow>(
    `select * from zt_orgs o where deleted_at is null and exists (select 1 from zt_contract_dates d where d.org_id = o.id and d.done_at is null and d.remind_on <= $1::date + 1 and d.due >= $1::date - $2::int)`,
    [day, LATE_DAYS + 1],
  );
  for (const org of orgs)
    // one company with a problem never stops the others
    await mailOrg(db, org, result).catch((e) => {
      console.warn('[reminders] contract dates skipped', org.id, e instanceof Error ? e.message : e);
      result.failed++;
    });
  return result;
}

async function mailOrg(db: DbClient, org: OrgRow, result: { sent: number; failed: number }): Promise<void> {
  if (trialOf(org)?.over) return;
  const today = toISODate(new Date(), org.time_zone);
  if (isoWeekday(today) > 5 || (holidayMap([Number(today.slice(0, 4))], orgRules(org).extraHolidays).get(today)?.factor ?? 0) >= 1) return;
  const { rows } = await db.query<Row>(`select ${COLS} from zt_contract_dates where org_id = $1 and done_at is null and remind_on <= $2::date and due >= $2::date - $3::int order by due, created_at`, [org.id, today, LATE_DAYS]);
  const people = new Map((await db.query<UserRow>(`select * from zt_users where org_id = $1 and deleted_at is null and (id = any($2::uuid[]) or role in ('manager','admin','owner')) order by created_at`, [org.id, rows.map((r) => r.user_id)])).rows.map((u) => [u.id, u]));
  const readers = [...people.values()].filter((u) => u.active && u.email && hasRole(u, 'manager'));
  const admins = readers.filter((u) => hasRole(u, 'admin'));
  const post = new Map<UserRow, Row[]>();
  for (const r of rows) {
    const u = people.get(r.user_id);
    if (!u || !matters(r, u, today)) continue;
    // nobody is told about their own contract, unless there is no one else
    const others = admins.filter((a) => a.id !== u.id);
    const leads = r.kind === 'other' || !u.active ? [] : await leadsOf(db, u, u.id);
    for (const to of new Set([...(others.length ? others : admins), ...readers.filter((x) => leads.some((l) => l.email === x.email))])) post.set(to, [...(post.get(to) ?? []), r]);
  }
  for (const [to, dates] of post) {
    // taken before the mail goes out: two runs send one, and what was changed or done in the meantime is left alone
    const { rows: taken } = await db.query<Row>(
      `update zt_contract_dates set told_to = told_to || $2::uuid from unnest($1::uuid[], $3::date[]) as x(which, day)
        where id = which and due = day and done_at is null and remind_on <= $4::date and not ($2::uuid = any(told_to)) returning ${COLS}`,
      [dates.map((d) => d.id), to.id, dates.map((d) => d.due), today],
    );
    const news = dates.flatMap((d) => taken.filter((t) => t.id === d.id));
    if (!news.length) continue;
    const ok = await mailTo(org, to.email!, ...text(news, people, to, today), 'contract_dates').catch(() => false);
    result[ok ? 'sent' : 'failed']++;
    if (!ok) await db.query(`update zt_contract_dates set told_to = array_remove(told_to, $2::uuid) where id = any($1::uuid[])`, [news.map((d) => d.id), to.id]);
    if (env.resendApiKey) await new Promise((r) => setTimeout(r, 500)); // the provider takes about two a second
  }
}

function text(dates: Row[], people: Map<string, UserRow>, to: UserRow, today: ISODate): [string, string, string] {
  const title = dates.length === 1 ? 'Ein Termin steht an' : `${dates.length} Termine stehen an`;
  const list = dates.map((r) => `• ${people.get(r.user_id)!.name}: ${dateText(r, today, fmtDate(r.due))}`).join('\n');
  const why = dateHints(dates, today).join(' ');
  return [title, title, `Hallo ${callName(to.name)},\n\nbitte denk daran:\n${list}\n${why ? `\n${why}\n` : ''}\nAlle offenen Termine stehen auf der Startseite:\n${env.appUrl}/admin`];
}
