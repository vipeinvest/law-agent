import 'server-only';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { dateText, DATE_KINDS, LEAD_DAYS, movedProbation, settledBy, type ContractDate, type DateKind } from '@/domain/contract-dates';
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
import { leadsOf } from './team';
import { trialOf } from './trial';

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
  told: boolean;
  done: boolean;
}
const COLS = `id, user_id, kind, label, due::text, remind_on::text, told_for is not distinct from due as told, done_at is not null as done`;
const toDate = (r: Row): ContractDate => ({ id: r.id, userId: r.user_id, kind: r.kind, label: r.label, due: r.due, remindOn: r.remind_on, told: r.told, done: r.done });

export async function listContractDates(db: DbClient, orgId: string, userIds?: string[]): Promise<ContractDate[]> {
  const { rows } = await db.query<Row>(`select ${COLS} from zt_contract_dates where org_id = $1 and ($2::uuid[] is null or user_id = any($2::uuid[])) order by done_at is not null, due, created_at`, [orgId, userIds ?? null]);
  return rows.map(toDate);
}

const PUT = `insert into zt_contract_dates (org_id, user_id, kind, label, due, remind_on) values ($1,$2,$3,$4,$5::date,$6::date)
  on conflict (user_id, kind) where kind <> 'other' and done_at is null do update set due = excluded.due, remind_on = excluded.remind_on returning id`;
/** With somebody new, in the same step. */
export async function addDates(c: DbClient, org: OrgRow, userId: string, dates: Array<z.infer<typeof newDateSchema>>): Promise<void> {
  const today = toISODate(new Date(), org.time_zone);
  for (const d of dates.filter((x) => x.due >= today)) await c.query(PUT, [org.id, userId, d.kind, null, d.due, addDays(d.due, -LEAD_DAYS[d.kind])]);
}

export async function saveContractDate(db: Db, org: OrgRow, actor: AuditActor, b: z.infer<typeof contractDateSchema>): Promise<void> {
  if (b.kind === 'other' && !b.label) throw new ApiError(400, 'Bitte angeben, woran erinnert werden soll.');
  if (b.due < toISODate(new Date(), org.time_zone)) throw new ApiError(400, 'Dieser Tag ist schon vorbei. Bitte das Datum prüfen.');
  const { rows: known } = await db.query(`select 1 from zt_users where org_id = $1 and id = $2 and deleted_at is null`, [org.id, b.userId]);
  if (!known.length) throw new ApiError(404, 'Person nicht gefunden.');
  const label = b.kind === 'other' ? b.label! : null;
  const remindOn = addDays(b.due, -b.lead);
  let id = b.id;
  if (id) {
    // a reminder that is put off comes once more
    const { rows } = await db.query<{ id: string }>(
      `update zt_contract_dates set label = $4, due = $5::date, remind_on = $6::date, told_for = case when remind_on < $6::date then null else told_for end
        where org_id = $1 and id = $2 and user_id = $3 and kind = $7 and done_at is null returning id`,
      [org.id, id, b.userId, label, b.due, remindOn, b.kind],
    );
    if (!rows.length) throw new ApiError(404, 'Dieser Termin ist nicht mehr offen. Bitte die Seite neu laden.');
  } else id = (await db.query<{ id: string }>(PUT, [org.id, b.userId, b.kind, label, b.due, remindOn])).rows[0].id;
  // what is about a person stays out of the log, except which day it is
  await audit(db, actor, org.id, 'contract_date.set', 'user', b.userId, null, { kind: b.kind, due: b.due });
}

export async function closeContractDate(db: Db, org: OrgRow, actor: AuditActor, id: string, done: boolean): Promise<void> {
  const { rows } = await db
    .query<{ user_id: string; kind: string; due: string }>(`update zt_contract_dates set done_at = case when $3 then now() end where org_id = $1 and id = $2 and (done_at is null) = $3 returning user_id, kind, due::text`, [org.id, id, done])
    .catch((e: { code?: string }) => {
      if (e.code === '23505') throw new ApiError(409, 'Dafür ist schon ein neuer Termin eingetragen.');
      throw e;
    });
  if (rows[0]) return audit(db, actor, org.id, done ? 'contract_date.done' : 'contract_date.reopen', 'user', rows[0].user_id, null, { kind: rows[0].kind, due: rows[0].due });
  const { rows: there } = await db.query(`select 1 from zt_contract_dates where org_id = $1 and id = $2`, [org.id, id]);
  if (!there.length) throw new ApiError(404, 'Diesen Termin gibt es nicht mehr.');
}
export async function dropContractDate(db: Db, org: OrgRow, actor: AuditActor, id: string): Promise<void> {
  const { rows } = await db.query<{ user_id: string; kind: string; due: string }>(`delete from zt_contract_dates where org_id = $1 and id = $2 returning user_id, kind, due::text`, [org.id, id]);
  if (rows[0]) await audit(db, actor, org.id, 'contract_date.delete', 'user', rows[0].user_id, { kind: rows[0].kind, due: rows[0].due }, null);
}

/** Somebody starts on another day than planned: the end of the trial period goes along. */
export async function moveProbation(c: DbClient, userId: string, before: ISODate | null | undefined, after: ISODate | null | undefined): Promise<void> {
  if (!before || !after || before === after) return;
  const { rows } = await c.query<{ id: string; due: string; lead: number }>(`select id, due::text, due - remind_on as lead from zt_contract_dates where user_id = $1 and kind = 'probation' and done_at is null`, [userId]);
  const due = rows[0] && movedProbation(rows[0].due, before, after);
  if (due) await c.query(`update zt_contract_dates set due = $2::date, remind_on = $3::date where id = $1`, [rows[0].id, due, addDays(due, -rows[0].lead)]);
}

export interface DateAhead extends ContractDate {
  name: string;
}
/** What has to be thought of now. Whoever leads a team sees the trial periods and fixed terms in it, the rest is for admins. */
export async function datesAhead(db: DbClient, s: Session, today: ISODate): Promise<DateAhead[]> {
  const people = new Map((await visibleUsers(db, s.user)).map((u) => [u.id, u]));
  if (s.user.role !== 'owner') people.delete(s.user.id); // others look after one's own contract
  const { rows } = await db.query<Row>(`select ${COLS} from zt_contract_dates where org_id = $1 and done_at is null and remind_on <= $2::date and user_id = any($3::uuid[]) and ($4 or kind <> 'other') order by due, created_at`, [s.org.id, today, [...people.keys()], hasRole(s.user, 'admin')]);
  return rows.map((r) => ({ ...toDate(r), name: people.get(r.user_id)!.name })).filter((d) => !settledBy(d.due, people.get(d.userId)!.employment?.endDate));
}

/** On the morning of a working day: once by mail, to the admins and to whoever leads the person. */
export async function mailContractDates(db: DbClient): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  const { rows: orgs } = await db.query<OrgRow>(`select * from zt_orgs o where deleted_at is null and exists (select 1 from zt_contract_dates d where d.org_id = o.id and d.done_at is null and d.remind_on <= current_date + 1 and d.told_for is distinct from d.due)`);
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
  // taken before the mails go out: two runs send one
  const { rows } = await db.query<Row>(
    `update zt_contract_dates d set told_for = d.due from zt_users u where u.id = d.user_id and u.active and u.deleted_at is null and d.org_id = $1 and d.done_at is null and d.remind_on <= $2::date
       and d.told_for is distinct from d.due and coalesce(u.employment->>'endDate', '9999') > d.due::text returning d.id, d.user_id, d.kind, d.label, d.due::text, d.remind_on::text, true as told, false as done`,
    [org.id, today],
  );
  if (!rows.length) return;
  const told = new Set<string>();
  try {
    const { rows: people } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and id = any($2::uuid[])`, [org.id, [...new Set(rows.map((r) => r.user_id))]]);
    const { rows: admins } = await db.query<Pick<UserRow, 'id' | 'name'> & { email: string }>(`select id, name, email from zt_users where org_id = $1 and active and deleted_at is null and email is not null and role in ('admin','owner') order by created_at`, [org.id]);
    const post = new Map<string, { name: string; dates: Row[] }>();
    const add = (to: { email: string; name: string }, r: Row) => {
      const mine = post.get(to.email) ?? { name: to.name, dates: [] };
      if (!mine.dates.includes(r)) mine.dates.push(r);
      post.set(to.email, mine);
    };
    for (const r of rows.sort((a, b) => a.due.localeCompare(b.due))) {
      const u = people.find((p) => p.id === r.user_id)!;
      // nobody is told about their own contract, unless there is no one else
      const others = admins.filter((a) => a.id !== u.id);
      for (const a of others.length ? others : admins) add(a, r);
      if (r.kind !== 'other') for (const lead of await leadsOf(db, u, u.id)) add(lead, r);
      if (!admins.length) told.add(r.id); // there is nobody to tell
    }
    for (const [email, { name, dates }] of post) {
      const list = dates.map((r) => `• ${people.find((p) => p.id === r.user_id)!.name}: ${dateText(r, today, fmtDate(r.due))}`).join('\n');
      const why = [
        dates.some((r) => r.kind === 'probation') && 'In der Probezeit können beide Seiten das Dienstverhältnis ohne Frist beenden, danach gelten Kündigungsfristen.',
        dates.some((r) => r.kind === 'fixed_term') && 'Wird nach dem Ende einer Befristung einfach weitergearbeitet, gilt der Vertrag meist als unbefristet.',
      ].filter(Boolean);
      const title = dates.length === 1 ? 'Ein Termin steht an' : `${dates.length} Termine stehen an`;
      const ok = await mailTo(org, email, title, title, `Hallo ${name.split(' ')[0]},\n\nbitte rechtzeitig entscheiden:\n${list}\n${why.length ? `\n${why.join(' ')}\n` : ''}\nAlle offenen Termine stehen auf der Startseite:\n${env.appUrl}/admin`, 'contract_dates').catch(() => false);
      result[ok ? 'sent' : 'failed']++;
      if (ok) dates.forEach((r) => told.add(r.id));
      if (env.resendApiKey) await new Promise((r) => setTimeout(r, 500)); // the provider takes about two a second
    }
  } finally {
    // of these nobody has heard: the next morning tries again
    const lost = rows.filter((r) => !told.has(r.id)).map((r) => r.id);
    if (lost.length) await db.query(`update zt_contract_dates set told_for = null where id = any($1::uuid[])`, [lost]);
  }
}
