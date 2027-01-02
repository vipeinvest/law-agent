import 'server-only';
import { z } from 'zod';
import type { DbClient } from '@/db/client';
import { toISODate } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { env } from './env';
import { fmtMonth } from './format';
import { mailTo } from './mail';
import type { OrgRow, UserRow } from './org';
import { seesPayItems } from './pay-items';
import { assertCanRead } from './team';
import { countEvent } from './rate-limit';
import { trialOf } from './trial';

/** Payroll asks, admins answer. Managers see neither: it can be about pay. */
export interface PayrollQuestion {
  id: string;
  userId: string | null;
  /** Null when it is about the whole month. */
  name: string | null;
  year: number;
  month: number;
  question: string;
  askedBy: string | null;
  /** The day. */
  askedAt: string;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  /** The reader asked it and may take it back as long as there is no answer. */
  own: boolean;
}

const text = (max: number) => z.string().trim().min(1).max(max);
export const QUESTION_MAX = 1000;
export const askSchema = z.object({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12), userId: z.string().uuid().nullable(), question: text(QUESTION_MAX), request: z.string().uuid() });
export const answerSchema = z.object({ id: z.string().uuid(), answer: text(QUESTION_MAX) });

const monthOf = (q: { year: number; month: number }) => `${q.year}-${String(q.month).padStart(2, '0')}`;

/** The questions about a month, and those of other months that nobody has answered yet or that have a new answer. */
export async function payrollQuestions(db: DbClient, s: Session, year: number, month: number): Promise<PayrollQuestion[]> {
  if (!seesPayItems(s.user)) return [];
  const { rows } = await db.query<{ id: string; user_id: string | null; name: string | null; year: number; month: number; question: string; created_by: string | null; asked_by: string | null; created_at: string; answer: string | null; answered_by: string | null; answered_at: string | null }>(
    `select q.id, q.user_id, u.name, q.year, q.month, q.question, q.created_by, a.name as asked_by, q.created_at, q.answer, b.name as answered_by, q.answered_at
       from zt_payroll_questions q left join zt_users u on u.id = q.user_id left join zt_users a on a.id = q.created_by left join zt_users b on b.id = q.answered_by
      where q.org_id = $1 and ((q.year = $2 and q.month = $3) or q.answer is null or q.answered_at > now() - interval '14 days')
      order by q.answer is not null, q.year, q.month, q.created_at, q.id`,
    [s.org.id, year, month],
  );
  return rows.map((r) => ({ id: r.id, userId: r.user_id, name: r.name, year: r.year, month: r.month, question: r.question, askedBy: r.asked_by, askedAt: toISODate(r.created_at, s.org.time_zone), answer: r.answer, answeredBy: r.answered_by, answeredAt: r.answered_at && toISODate(r.answered_at, s.org.time_zone), own: r.created_by === s.user.id }));
}

/** For the start page of the admins: how many wait for an answer, and the month of the oldest. */
export async function waitingQuestions(db: DbClient, orgId: string): Promise<{ count: number; month: string } | null> {
  const { rows } = await db.query<{ year: number; month: number }>(`select year, month from zt_payroll_questions where org_id = $1 and answer is null order by year, month`, [orgId]);
  return rows.length ? { count: rows.length, month: monthOf(rows[0]) } : null;
}

export async function askQuestion(db: DbClient, s: Session, actor: AuditActor, q: z.infer<typeof askSchema>): Promise<void> {
  if (s.user.role !== 'payroll') throw new ApiError(403, 'Rückfragen stellt die Lohnverrechnung.');
  if (q.userId) await assertCanRead(db, s, q.userId);
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from zt_payroll_questions where org_id = $1 and answer is null`, [s.org.id]);
  if (rows[0].n >= 200) throw new ApiError(409, 'Es sind schon 200 Rückfragen offen. Bitte zuerst die Antworten abwarten.');
  const added = await db.query<{ id: string }>(
    `insert into zt_payroll_questions (org_id, user_id, year, month, question, created_by, request) values ($1, $2, $3, $4, $5, $6, $7) on conflict (org_id, request) do nothing returning id`,
    [s.org.id, q.userId, q.year, q.month, q.question, s.user.id, q.request],
  );
  if (!added.rows.length) return;
  await audit(db, actor, s.org.id, 'payroll.question', 'payroll_question', added.rows[0].id, null, { user_id: q.userId, year: q.year, month: q.month });
  await tell(db, s.org, 'questions');
}

export async function answerQuestion(db: DbClient, s: Session, actor: AuditActor, id: string, answer: string): Promise<void> {
  const { rows } = await db.query<{ user_id: string | null; year: number; month: number }>(`update zt_payroll_questions set answer = $3, answered_at = now(), answered_by = $4 where org_id = $1 and id = $2 and answer is null returning user_id, year, month`, [s.org.id, id, answer, s.user.id]);
  if (!rows.length) {
    const there = await db.query(`select 1 from zt_payroll_questions where org_id = $1 and id = $2`, [s.org.id, id]);
    throw there.rows.length ? new ApiError(409, 'Diese Rückfrage hat inzwischen jemand anderer beantwortet. Bitte neu laden.') : new ApiError(404, 'Diese Rückfrage gibt es nicht mehr. Bitte neu laden.');
  }
  await audit(db, actor, s.org.id, 'payroll.answer', 'payroll_question', id, null, rows[0]);
  await tell(db, s.org, 'answers');
}

/** Whoever asked takes it back; an answered question stays. */
export async function withdrawQuestion(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<void> {
  const { rows } = await db.query<{ user_id: string | null; year: number; month: number }>(`delete from zt_payroll_questions where org_id = $1 and id = $2 and created_by = $3 and answer is null returning user_id, year, month`, [s.org.id, id, s.user.id]);
  if (!rows.length) throw new ApiError(409, 'Diese Rückfrage ist schon beantwortet oder zurückgenommen. Bitte neu laden.');
  await audit(db, actor, s.org.id, 'payroll.question_withdrawn', 'payroll_question', id, rows[0], null);
}

type Kind = 'questions' | 'answers';
/** Several in a row are one mail; what comes later follows in the morning. */
const QUIET = { max: 1, windowMinutes: 60 };
/** After so many days nobody is told any more: an address that never works would be tried every morning. */
const TRY_DAYS = 14;

/** A mail names the company, the month and how many, never what it is about: that stays in the app. */
async function tell(db: DbClient, org: OrgRow, kind: Kind, morning = false): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  if (trialOf(org)?.over) return out;
  const [col, since] = kind === 'questions' ? ['told_at', 'answer is null and created_at'] : ['answer_told_at', 'answered_at'];
  const open: string[] = [];
  const release = (ids: string[]) => db.query(`update zt_payroll_questions set ${col} = null where id = any($1::uuid[])`, [ids]);
  try {
    // counts for two at the same time as well, and stays when the question is taken back
    if ((await countEvent(db, `payrollquestions:${org.id}:${kind}`, QUIET)) && !morning) return out;
    // claimed before the mail goes out, so that two runs send one
    const { rows } = await db.query<{ id: string; year: number; month: number; created_by: string | null }>(`update zt_payroll_questions set ${col} = now() where org_id = $1 and ${col} is null and ${since} > now() - ($2 || ' days')::interval returning id, year, month, created_by`, [org.id, String(TRY_DAYS)]);
    if (!rows.length) return out;
    open.push(...rows.map((r) => r.id));
    const { rows: readers } = await db.query<UserRow>(`select * from zt_users where org_id = $1 and active and deleted_at is null and email is not null and last_login_at is not null and role = any($2::text[]) order by created_at`, [org.id, kind === 'questions' ? ['admin', 'owner'] : ['payroll']]);
    const told = new Set<string>();
    for (const u of readers) {
      // an answer goes to whoever asked, and to all of payroll when that person is not there any more
      const mine = kind === 'questions' ? rows : rows.filter((r) => r.created_by === u.id || !readers.some((x) => x.id === r.created_by));
      if (!mine.length) continue;
      if (await mailTo(org, u.email!, ...mailText(org, kind, mine, await several(db, u)), 'payroll_question')) {
        out.sent++;
        mine.forEach((r) => told.add(r.id));
        open.splice(0, open.length, ...open.filter((id) => !told.has(id)));
      } else out.failed++;
    }
  } catch (e) {
    // the question or answer is saved all the same
    console.warn('[payroll questions] mail failed', org.id, e instanceof Error ? e.message : e);
    out.failed++;
  }
  // one who knows is enough; what nobody was told is tried again in the morning
  if (open.length) await release(open).catch(() => undefined);
  return out;
}

/** With several companies in one mailbox a link to a page of this one could open another. */
const several = async (db: DbClient, u: UserRow) => (await db.query(`select 1 from zt_users x join zt_orgs o on o.id = x.org_id where lower(x.email) = lower($1) and x.active and x.deleted_at is null and o.deleted_at is null limit 2`, [u.email])).rows.length > 1;

function mailText(org: OrgRow, kind: Kind, rows: Array<{ year: number; month: number }>, firms: boolean): [subject: string, title: string, text: string] {
  const months = [...new Map([...rows].sort((a, b) => monthOf(a).localeCompare(monthOf(b))).map((r) => [monthOf(r), fmtMonth(r.year, r.month)]))];
  const names = months.map(([, label]) => label).join(', ');
  const one = rows.length === 1;
  const link = `${env.appUrl}${firms ? '/firmen' : '/admin/export'}?m=${months[0][0]}${firms ? '' : '#rueckfragen'}`;
  return kind === 'questions'
    ? [`${org.name}: ${one ? 'Rückfrage' : 'Rückfragen'} der Lohnverrechnung`, 'Rückfragen der Lohnverrechnung', `Guten Tag,\n\ndie Lohnverrechnung hat ${one ? 'eine Rückfrage' : `${rows.length} Rückfragen`} zu ${names}. Lesen und beantworten kannst du sie unter „Export“:\n${link}`]
    : [`${org.name}: ${one ? 'Antwort' : 'Antworten'} auf deine Rückfragen`, one ? 'Rückfrage beantwortet' : 'Rückfragen beantwortet', `Guten Tag,\n\n${org.name} hat ${one ? 'eine deiner Rückfragen' : `${rows.length} deiner Rückfragen`} zu ${names} beantwortet:\n${link}`];
}

/** In the morning: what came shortly after another one, or where no mail went out. */
export async function tellQuestions(db: DbClient): Promise<{ sent: number; failed: number }> {
  const total = { sent: 0, failed: 0 };
  const { rows: orgs } = await db.query<OrgRow>(`select o.* from zt_orgs o where o.deleted_at is null and exists (select 1 from zt_payroll_questions q where q.org_id = o.id and (case when q.answer is null then q.told_at else q.answer_told_at end) is null and coalesce(q.answered_at, q.created_at) > now() - ($1 || ' days')::interval)`, [String(TRY_DAYS)]);
  for (const org of orgs)
    for (const kind of ['questions', 'answers'] as const) {
      const r = await tell(db, org, kind, true);
      total.sent += r.sent;
      total.failed += r.failed;
    }
  return total;
}
