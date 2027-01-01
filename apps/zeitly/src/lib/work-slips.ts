import 'server-only';
import type { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { entryNetMinutes } from '@/domain/rules';
import { addDays, toISODate } from '@/domain/time';
import { isTravel, type ISODate } from '@/domain/types';
import { secondName } from '@/domain/project-label';
import { OWN_LINES, SLIP_DAYS, type BookedJob, type slipSchema, type SlipSheet, type Stroke } from '@/domain/work-slip';
import { tk } from '@/i18n/core';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { hasRole, type Session } from './auth';
import { inTx } from './locks';
import { orgRules, type OrgRow, type UserRow } from './org';
import { ownNote } from './project-report';
import { listEntriesOf, toEntry, type ProjectRow } from './repo';

/** Whether people have customers sign for the work on the phone. */
export const workSlips = (org: Pick<OrgRow, 'settings'>): boolean => org.settings?.workSlips === true;

export interface Slip extends SlipSheet {
  id: string;
  no: number;
  date: ISODate;
  userId: string;
  /** Who was there; of somebody who was anonymised the name is gone. */
  by: string;
  projectId: string | null;
  signer: string | null;
  signedAt: string | null;
  billedOn: string | null;
}
export type SignedSlip = Slip & { strokes: Stroke[] | null };

interface Row {
  id: string;
  no: number;
  date: string;
  user_id: string;
  by: string;
  project_id: string | null;
  sheet: SlipSheet;
  signer: string | null;
  signed_at: Date | string | null;
  billed_on: string | null;
  strokes?: Stroke[] | null;
}
const COLS = `w.id, w.no, to_char(w.date, 'YYYY-MM-DD') as date, w.user_id, u.name as by, w.project_id, w.sheet, w.signer, w.signed_at, to_char(w.billed_on, 'YYYY-MM-DD') as billed_on`;
const toSlip = (r: Row): Slip => ({ ...r.sheet, id: r.id, no: r.no, date: r.date, userId: r.user_id, by: r.by, projectId: r.project_id, signer: r.signer, signedAt: r.signed_at && new Date(r.signed_at).toISOString(), billedOn: r.billed_on });
const withStrokes = (r: Row): SignedSlip => ({ ...toSlip(r), strokes: r.strokes ?? null });
/** The log says what happened, not what the customer signed. */
const logged = (x: Pick<Slip, 'no' | 'date' | 'projectId' | 'signedAt' | 'userId'>) => ({ no: x.no, date: x.date, project_id: x.projectId, signed: !!x.signedAt, user_id: x.userId });

export interface SlipFilter {
  userId?: string;
  projectId?: string;
  from?: ISODate;
  to?: ISODate;
  /** Not on an invoice yet. */
  open?: boolean;
  ids?: string[];
}
const WHERE = `w.org_id = $1 and ($2::uuid is null or w.user_id = $2) and ($3::uuid is null or w.project_id = $3) and w.date between $4 and $5 and ($6::boolean is null or (w.billed_on is null) = $6) and ($7::uuid[] is null or w.id = any($7))`;
const params = (orgId: string, f: SlipFilter) => [orgId, f.userId ?? null, f.projectId ?? null, f.from ?? '2000-01-01', f.to ?? '2200-01-01', f.open ?? null, f.ids ?? null];
/** The latest first. */
export async function listSlips(db: DbClient, orgId: string, f: SlipFilter, limit = 1000): Promise<Slip[]> {
  const { rows } = await db.query<Row>(`select ${COLS} from zt_work_slips w join zt_users u on u.id = w.user_id where ${WHERE} order by w.date desc, w.no desc limit ${Number(limit)}`, params(orgId, f));
  return rows.map(toSlip);
}
/** With the signatures, in the order of their numbers, for paper. */
export async function signedSlips(db: DbClient, orgId: string, f: SlipFilter, limit: number): Promise<SignedSlip[]> {
  const { rows } = await db.query<Row>(`select ${COLS}, w.strokes from zt_work_slips w join zt_users u on u.id = w.user_id where ${WHERE} order by w.no limit ${Number(limit)}`, params(orgId, f));
  return rows.map(withStrokes);
}
/** Whoever wrote it and the office; for everybody else it is not there. */
export async function slipFor(db: DbClient, s: Session, id: string): Promise<SignedSlip> {
  const [slip] = await signedSlips(db, s.org.id, { ids: [id] }, 1);
  if (!slip || (slip.userId !== s.user.id && !hasRole(s.user, 'admin'))) throw new ApiError(404, tk('Diesen Arbeitsschein gibt es nicht mehr.'));
  return slip;
}

export async function saveSlip(db: Db, s: Session, actor: AuditActor, b: z.output<typeof slipSchema>): Promise<{ slip: { id: string; no: number }; known: boolean }> {
  const today = toISODate(new Date(), s.org.time_zone);
  if (b.date > today) throw new ApiError(400, tk('Der Tag liegt in der Zukunft.'));
  return inTx(db, async (c) => {
    // the next number is given to one at a time
    await c.query(`select id from zt_orgs where id = $1 for update`, [s.org.id]);
    const { rows: sent } = await c.query<{ id: string; no: number }>(`select id, no from zt_work_slips where user_id = $1 and request = $2`, [s.user.id, b.request]);
    if (sent[0]) return { slip: sent[0], known: true };
    if (!workSlips(s.org) || s.user.role === 'payroll') throw new ApiError(403, tk('Arbeitsscheine werden in deinem Betrieb hier nicht geschrieben.'));
    if (b.date < addDays(today, -SLIP_DAYS)) throw new ApiError(400, tk('Der Tag liegt zu lange zurück. Bitte melde dich dazu im Büro.'));
    const { rows: projects } = b.projectId ? await c.query<ProjectRow>(`select * from zt_projects where org_id = $1 and id = $2`, [s.org.id, b.projectId]) : { rows: [] };
    const project = projects[0];
    if (b.projectId && !project) throw new ApiError(400, 'Projekt nicht gefunden.');
    const short = project && secondName(project);
    const sheet: SlipSheet = { project: project ? `${project.name}${short ? ` (${short})` : ''}` : null, customer: b.customer || project?.customer || null, done: b.done, material: b.material, lines: b.lines };
    const now = Date.now();
    const at = b.signature && new Date(b.signature.at).getTime();
    // a phone may be late with sending, but its clock cannot be ahead
    const signedAt = at && new Date(at > now || at < now - (SLIP_DAYS + 1) * 86_400_000 ? now : at);
    const { rows } = await c.query<{ id: string; no: number }>(
      // the log keeps the numbers of those that were taken out
      `insert into zt_work_slips (org_id, user_id, project_id, no, date, sheet, signer, strokes, signed_at, request)
       select $1, $2, $3, 1 + greatest((select coalesce(max(no), 0) from zt_work_slips where org_id = $1), (select coalesce(max((before->>'no')::int), 0) from zt_audit_log where org_id = $1 and action = 'slip.delete')), $4, $5, $6, $7, $8, $9
       returning id, no`,
      [s.org.id, s.user.id, b.projectId, b.date, JSON.stringify(sheet), b.signature?.name ?? null, b.signature && JSON.stringify(b.signature.strokes), signedAt && signedAt.toISOString(), b.request],
    );
    await audit(c, actor, s.org.id, 'slip.create', 'slip', rows[0].id, null, logged({ no: rows[0].no, date: b.date, projectId: b.projectId, signedAt: signedAt ? 'yes' : null, userId: s.user.id }));
    return { slip: rows[0], known: false };
  });
}

/** Marks slips that are on an invoice, or takes the mark away again. */
export async function markBilled(db: Db, s: Session, actor: AuditActor, ids: string[], billed: boolean): Promise<number> {
  const today = toISODate(new Date(), s.org.time_zone);
  return inTx(db, async (c) => {
    const { rows } = await c.query<{ no: number }>(`update zt_work_slips set billed_on = $3 where org_id = $1 and id = any($2::uuid[]) and (billed_on is null) = $4 returning no`, [s.org.id, ids, billed ? today : null, billed]);
    if (rows.length) await audit(c, actor, s.org.id, 'slip.billed', 'org', s.org.id, null, { billed, nos: rows.map((r) => r.no).sort((a, b) => a - b) });
    return rows.length;
  });
}

/** One written by mistake. What is on an invoice stays. */
export async function removeSlip(db: Db, s: Session, actor: AuditActor, id: string): Promise<void> {
  await inTx(db, async (c) => {
    const { rows } = await c.query<Row>(`select ${COLS} from zt_work_slips w join zt_users u on u.id = w.user_id where w.org_id = $1 and w.id = $2 for update of w`, [s.org.id, id]);
    if (!rows[0]) throw new ApiError(404, tk('Diesen Arbeitsschein gibt es nicht mehr.'));
    if (rows[0].billed_on) throw new ApiError(409, 'Der Arbeitsschein ist schon verrechnet. Nimm zuerst das Häkchen weg.');
    await c.query(`delete from zt_work_slips where id = $1`, [id]);
    await audit(c, actor, s.org.id, 'slip.delete', 'slip', id, logged(toSlip(rows[0])), null);
  });
}

/** What somebody has booked on projects in these days, to start a slip with. */
export async function bookedJobs(db: DbClient, org: OrgRow, user: UserRow, from: ISODate, to: ISODate): Promise<BookedJob[]> {
  const rules = orgRules(org);
  const jobs = new Map<string, BookedJob>();
  const { rows } = await db.query<{ key: string }>(`select to_char(date, 'YYYY-MM-DD') || ' ' || project_id as key from zt_work_slips where org_id = $1 and date between $2 and $3 and project_id is not null`, [org.id, from, to]);
  const written = new Set(rows.map((r) => r.key));
  for (const e of await listEntriesOf(db, org.id, [user.id], from, to)) {
    if (!e.project_id || e.type === 'oncall') continue;
    const key = `${e.date} ${e.project_id}`;
    const job = jobs.get(key) ?? { date: e.date, projectId: e.project_id, work: 0, travel: 0, done: '', written: written.has(key) };
    job[isTravel(e.type) ? 'travel' : 'work'] += entryNetMinutes(toEntry(e), rules);
    const note = ownNote(e.note);
    if (note && !job.done.split('\n').includes(note)) job.done = [job.done, note].filter(Boolean).join('\n');
    jobs.set(key, job);
  }
  return [...jobs.values()].reverse();
}

export async function openSlips(db: DbClient, orgId: string): Promise<number> {
  return (await db.query<{ n: number }>(`select count(*)::int as n from zt_work_slips where org_id = $1 and billed_on is null`, [orgId])).rows[0].n;
}

/** What people booked that day on the project of a slip, in minutes, where the hours they wrote for themselves differ: one of the two is wrong, and somebody pays for it. */
export async function missingHours(db: DbClient, org: OrgRow, slips: Slip[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const own = (x: Slip) => x.lines.filter((l) => OWN_LINES.includes(l.label)).reduce((n, l) => n + l.minutes, 0);
  const about = slips.filter((x) => x.projectId && own(x));
  if (!about.length) return out;
  const rules = orgRules(org);
  const key = (user: string, date: string, project: string | null) => `${user} ${date} ${project}`;
  const days = about.map((x) => x.date).sort();
  const booked = new Map<string, number>();
  for (const e of await listEntriesOf(db, org.id, [...new Set(about.map((x) => x.userId))], days[0], days.at(-1)!)) {
    if (e.type === 'oncall') continue;
    const k = key(e.user_id, e.date, e.project_id);
    booked.set(k, (booked.get(k) ?? 0) + entryNetMinutes(toEntry(e), rules));
  }
  // several visits on one day are one sum in the records
  const written = new Map<string, number>();
  for (const x of about) written.set(key(x.userId, x.date, x.projectId), (written.get(key(x.userId, x.date, x.projectId)) ?? 0) + own(x));
  for (const x of about) {
    const k = key(x.userId, x.date, x.projectId);
    if (Math.abs((booked.get(k) ?? 0) - written.get(k)!) > 15) out.set(x.id, booked.get(k) ?? 0);
  }
  return out;
}
