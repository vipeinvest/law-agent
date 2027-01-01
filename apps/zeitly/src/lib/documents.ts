import 'server-only';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { byName } from '@/domain/by-name';
import { assignPages, DOCUMENT_KINDS, monthsIn, type Candidate, type DocumentKind, type PageGuess } from '@/domain/documents';
import { employedWithin } from '@/domain/stays';
import { addDays, monthRange, toISODate } from '@/domain/time';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import type { Session } from './auth';
import { env } from './env';
import { documentTitle, fmtMonth } from './format';
import { lockUsers } from './locks';
import { mailPerson } from './mail-person';
import type { UserRow } from './org';
import { pdfJob } from './pdf-pages';
import type { Whole } from './pdf-worker';
import { countEvent, tooMany } from './rate-limit';
import { visibleUsers } from './repo';

export const LIMITS = { files: 100, bytes: 20 * 1024 * 1024, pages: 400, documentBytes: 10 * 1024 * 1024, totalBytes: 60 * 1024 * 1024, trialUploads: 100, uploads: 4 };
/** Final payslips come after somebody has left. */
const LEFT_DAYS = 400;

/** Payslips are for the person and for those who do payroll, not for the manager. */
export const canDistribute = (u: Pick<UserRow, 'role'>) => u.role === 'payroll' || u.role === 'admin' || u.role === 'owner';
/** An office outside the company hands out what comes from payroll, and sees nothing else. */
export const kindsOf = (u: Pick<UserRow, 'role'>): DocumentKind[] => (u.role === 'payroll' ? ['payslip', 'annual'] : [...DOCUMENT_KINDS]);

export interface Recipient {
  id: string;
  name: string;
  /** Can sign in and has a page that shows documents. */
  access: boolean;
}
const hasAccess = (u: Pick<UserRow, 'email' | 'active' | 'role'>) => !!u.email && u.active && u.role !== 'payroll';

async function possibleRecipients(db: DbClient, s: Session): Promise<UserRow[]> {
  const since = addDays(toISODate(new Date(), s.org.time_zone), -LEFT_DAYS);
  return (await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => u.active || (u.employment?.endDate ?? '') >= since);
}
export async function documentRecipients(db: DbClient, s: Session): Promise<Recipient[]> {
  return (await possibleRecipients(db, s)).map((u) => ({ id: u.id, name: u.name, access: hasAccess(u) }));
}

export const documentSchema = z
  .object({
    kind: z.enum(DOCUMENT_KINDS),
    month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).nullable().default(null),
    /** What it is, for other documents; an addition for payslips, such as "Urlaubszuschuss". */
    label: z.string().trim().max(80).default(''),
  })
  .refine((d) => (d.kind === 'other' ? !!d.label : !!d.month), 'Bitte Zeitraum oder Bezeichnung angeben.');
export type DocumentInput = z.output<typeof documentSchema>;

export const distributeSchema = z.object({
  /** Of the files as they were when the pages were checked. */
  hashes: z.array(z.string().length(64)).max(LIMITS.files),
  mail: z.boolean().default(true),
  /** Pages counted from 0; null = the file as it is. */
  parts: z.array(z.object({ file: z.number().int().min(0), pages: z.array(z.number().int().min(0)).min(1).max(LIMITS.pages).nullable(), userId: z.string().uuid() })).min(1, 'Bitte mindestens eine Seite zuordnen.').max(LIMITS.pages),
});

function titleOf(d: DocumentInput): string {
  if (d.kind === 'other') return d.label;
  const [y, m] = d.month!.split('-').map(Number);
  return (d.kind === 'payslip' ? `Lohnzettel ${fmtMonth(y, m)}` : `Jahreslohnzettel ${y}`) + (d.label ? `, ${d.label}` : '');
}
const monthOf = (d: DocumentInput) => (d.kind === 'other' ? null : d.kind === 'annual' ? `${d.month!.slice(0, 4)}-01-01` : `${d.month}-01`);

export interface Upload {
  name: string;
  bytes: Uint8Array;
}
/** The files of the form, refused before anything is read when there is too much. */
export async function uploadsOf(form: FormData): Promise<Upload[]> {
  const files = form.getAll('files').filter((f): f is File => typeof f !== 'string');
  if (!files.length) throw new ApiError(400, 'Bitte mindestens ein PDF auswählen.');
  if (files.length > LIMITS.files) throw new ApiError(400, `Höchstens ${LIMITS.files} Dateien auf einmal.`);
  if (files.reduce((n, f) => n + f.size, 0) > LIMITS.bytes) throw new ApiError(413, `Zusammen höchstens ${LIMITS.bytes / 1024 / 1024} MB auf einmal.`);
  return Promise.all(files.map(async (f) => ({ name: f.name.slice(0, 200), bytes: new Uint8Array(await f.arrayBuffer()) })));
}
/** Reads an upload, and stops as soon as it is larger than allowed: the whole of it would lie in memory otherwise. */
export async function uploadForm(req: Request): Promise<FormData> {
  const max = LIMITS.bytes + 1024 * 1024;
  const tooLarge = () => new ApiError(413, `Zusammen höchstens ${LIMITS.bytes / 1024 / 1024} MB auf einmal.`);
  if (Number(req.headers.get('content-length')) > max) throw tooLarge();
  let size = 0;
  const counted = req.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform: (chunk, to) => ((size += chunk.byteLength) > max ? to.error(tooLarge()) : to.enqueue(chunk)) }));
  try {
    return await new Response(counted, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData();
  } catch {
    throw size > max ? tooLarge() : new ApiError(400, 'Der Upload ist nicht vollständig angekommen. Bitte nochmals versuchen.');
  }
}
export function formData(form: FormData): unknown {
  try {
    return JSON.parse(String(form.get('data')));
  } catch {
    throw new ApiError(400, 'Ungültige Anfrage.');
  }
}

let uploads = 0;
/** One request with files, from the limits to the answer. The container has 512 MB, so few at a time; the others are told before they send. */
export async function withUpload<T>(db: Db, s: Session, req: Request, work: (data: unknown, files: () => Promise<Upload[]>) => Promise<T>): Promise<T> {
  if (uploads >= LIMITS.uploads) throw new ApiError(503, 'Gerade werden andere Dateien verarbeitet. Bitte in einer Minute nochmals versuchen.');
  uploads++;
  try {
    await trialLimit(db, s);
    let form: FormData | null = await uploadForm(req);
    const data = formData(form);
    return await work(data, async () => {
      const files = await uploadsOf(form!);
      form = null; // else every file lies in memory twice
      return files;
    });
  } finally {
    uploads--;
  }
}

export interface FileProposal {
  /** One per page; for a file that can only be handed on whole there is one for all of it. */
  pages: PageGuess[];
  count: number;
  /** Why it cannot be taken apart. */
  whole: Whole | null;
  hash: string;
}
export interface Proposal {
  /** In how many steps to hand it out when every page carries its own copy of large pictures. */
  steps: number;
  files: FileProposal[];
  recipients: Recipient[];
  /** Have one of this kind for this time already. */
  has: string[];
  /** Months the files name, when the chosen one is not among them. */
  otherMonths: string[];
}

/** Reads the files and proposes who gets which page. Keeps nothing. */
export async function proposeDocuments(db: Db, s: Session, files: Upload[], d: DocumentInput): Promise<Proposal> {
  const users = await possibleRecipients(db, s);
  const { rows: profiles } = await db.query<{ user_id: string; first: string | null; last: string | null; sv: string | null }>(
    `select user_id, data->'person'->>'firstName' as first, data->'person'->>'lastName' as last, data->'person'->>'svNumber' as sv from zt_employee_profiles where org_id = $1`,
    [s.org.id],
  );
  const byId = new Map(profiles.map((p) => [p.user_id, p]));
  const people: Candidate[] = users.map((u) => {
    const p = byId.get(u.id);
    return { id: u.id, names: [...new Set([u.name, p?.first && p.last ? `${p.first} ${p.last}` : u.name])], svNumber: p?.sv?.replace(/\D/g, '') || null, personnelNo: u.personnel_no, boss: u.role === 'admin' || u.role === 'owner' };
  });
  const hashes = files.map((f) => sha(f.bytes));
  const { files: read } = await pdfJob({ files, maxPages: LIMITS.pages });
  const company = [s.org.name, (s.org.theme as { appName?: string } | null)?.appName ?? ''].filter(Boolean);
  const guesses = assignPages(files.map((f, i) => ({ name: f.name, pages: read[i].pages ?? [''] })), people, company);
  const { rows: has } = await db.query<{ user_id: string }>(`select distinct user_id from zt_documents where org_id = $1 and kind = $2 and month is not distinct from $3::date and title = $4`, [s.org.id, d.kind, monthOf(d), titleOf(d)]);
  const months = [...new Set(read.flatMap((r) => (r.pages ?? []).flatMap(monthsIn)))].sort();
  const fits = d.kind === 'payslip' ? months.includes(d.month!) : d.kind === 'annual' ? months.some((m) => m.startsWith(d.month!.slice(0, 4))) : true;
  return {
    steps: Math.ceil(read.reduce((n, r) => n + r.weight, 0) / LIMITS.totalBytes),
    files: read.map((r, i) => {
      return { pages: r.whole ? [wholeGuess(guesses[i])] : guesses[i], count: r.pages?.length ?? 0, whole: r.whole, hash: hashes[i] };
    }),
    recipients: users.map((u) => ({ id: u.id, name: u.name, access: hasAccess(u) })),
    has: has.map((r) => r.user_id),
    otherMonths: fits ? [] : months.slice(-3),
  };
}
/** Only when no page speaks of anybody else. */
function wholeGuess(pages: PageGuess[]): PageGuess {
  const ids = [...new Set(pages.flatMap((p) => (p.userId ? [p.userId] : p.people)))];
  const sure = pages.find((p) => p.userId);
  return ids.length === 1 && sure ? sure : { userId: null, by: null, found: null, people: ids, blank: !ids.length, follows: false, likely: false };
}

const sha = (...parts: Array<string | Uint8Array>) => parts.reduce((h, p) => h.update(p), createHash('sha256')).digest('hex');

/** A trial company has not been looked at by anybody yet, and reading files costs the server time. */
async function trialLimit(db: Db, s: Session): Promise<void> {
  if (!s.org.trial_ends_at) return;
  const wait = await countEvent(db, `documents:${s.org.id}`, { max: LIMITS.trialUploads, windowMinutes: 24 * 60 });
  if (wait) throw tooMany('In der Testphase ist die Zahl der Uploads begrenzt.', wait);
}

export interface Distributed {
  count: number;
  /** Were there already. */
  already: number;
}
export async function distributeDocuments(db: Db, s: Session, actor: AuditActor, files: Upload[], d: DocumentInput, b: z.output<typeof distributeSchema>): Promise<Distributed> {
  if (!kindsOf(s.user).includes(d.kind)) throw new ApiError(403, 'Diese Art von Dokument kann nur die Verwaltung der Firma verteilen.');
  const people = new Map((await possibleRecipients(db, s)).map((u) => [u.id, u]));
  if (b.parts.some((p) => !files[p.file] || !people.has(p.userId))) throw new ApiError(404, 'Person oder Datei nicht gefunden. Bitte die Seite neu laden.');
  // what was checked on the page and what is handed out have to be the same files
  const hashes = files.map((f) => sha(f.bytes));
  if (hashes.join() !== b.hashes.join()) throw new ApiError(409, 'Die Dateien haben sich seit der Kontrolle geändert. Bitte nochmals hochladen und die Zuordnung prüfen.');
  const title = titleOf(d);
  const { parts } = await pdfJob({ files, maxPages: LIMITS.pages, split: { parts: b.parts.map(({ file, pages }) => ({ file, pages })), title, maxBytes: LIMITS.documentBytes, maxTotal: LIMITS.totalBytes } });
  const ready = parts.map(({ bytes, text, look }, i) => {
    const p = b.parts[i];
    const what = JSON.stringify([d.kind, monthOf(d), title]);
    return { userId: p.userId, content: bytes, fingerprint: sha(what, text, look) };
  });
  const count = await db.tx(async (c) => {
    await lockUsers(c, [...new Set(ready.map((r) => r.userId))]);
    let n = 0;
    for (const r of ready) {
      const { rows } = await c.query<{ id: string }>(
        `insert into zt_documents (org_id, user_id, kind, title, month, size_bytes, content, fingerprint, created_by, mail)
          select $1, u.id, $3, $4, $5::date, $6, $7, $8, $9, $10 from zt_users u where u.id = $2 and u.org_id = $1 and u.deleted_at is null
          on conflict (user_id, fingerprint) do nothing returning id`,
        [s.org.id, r.userId, d.kind, title, monthOf(d), r.content.length, Buffer.from(r.content), r.fingerprint, s.user.id, b.mail && hasAccess(people.get(r.userId)!) ? 'open' : null],
      );
      if (!rows[0]) continue;
      n++;
      await audit(c, actor, s.org.id, 'document.give', 'document', rows[0].id, null, { user_id: r.userId, kind: d.kind, month: monthOf(d) });
    }
    return n;
  });
  return { count, already: ready.length - count };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** One mail per person, however many documents came, without a figure in it. Goes on with what an earlier run left. */
export async function mailDocuments(db: Db, s: Session): Promise<void> {
  const tried = new Set<string>();
  for (;;) {
    const { rows } = await db.query<{ id: string; kind: string; title: string; email: string; lang: string | null }>(
      `update zt_documents d set mail = 'failed' from zt_users u
        where u.id = d.user_id and d.org_id = $1 and d.mail = 'open' and u.email is not null and u.active
          and d.user_id = (select user_id from zt_documents where org_id = $1 and mail = 'open' and not user_id = any($2::uuid[]) order by user_id limit 1)
        returning d.id, d.kind, d.title, u.email, u.lang`,
      [s.org.id, [...tried]],
    );
    if (!rows.length) {
      // of somebody who has no access any more nothing is claimed; look past them
      const { rows: next } = await db.query<{ user_id: string }>(`select user_id from zt_documents where org_id = $1 and mail = 'open' and not user_id = any($2::uuid[]) order by user_id limit 1`, [s.org.id, [...tried]]);
      if (!next[0]) return;
      tried.add(next[0].user_id);
      continue;
    }
    const send = () => mailOne(s, rows);
    let result = await send();
    if (!result.ok && /rate.?limit|too many|429/i.test(result.error ?? '')) {
      await wait(2000);
      result = await send();
    }
    await db.query(`update zt_documents set mail = $2 where id = any($1::uuid[])`, [rows.map((r) => r.id), result.ok ? 'sent' : result.error?.startsWith('In der Testphase') ? 'limit' : 'failed']);
    if (env.resendApiKey) await wait(500); // the provider takes about two a second
  }
}
const mailOne = (s: Session, docs: Array<{ kind: string; title: string; email: string; lang: string | null }>) =>
  mailPerson(
    s.org,
    docs[0],
    'document',
    (t) => {
      const titles = docs.map((d) => documentTitle(d, t));
      const title = titles.length === 1 ? titles[0] : t('{n} neue Dokumente', { n: titles.length });
      return { subject: `${title} – ${s.org.name}`, title, text: [titles.length === 1 ? t('Für dich liegt ein neues Dokument bereit:') : t('Für dich liegen neue Dokumente bereit:'), titles.join('\n'), t('Ansehen: {link}', { link: `${env.appUrl}/app/dokumente` })].join('\n\n') };
    },
    { replyTo: s.user.email ?? undefined },
  );

/** A document as the person it belongs to sees it. */
export interface MyDocument {
  id: string;
  kind: DocumentKind;
  title: string;
  createdAt: string;
  openedAt: string | null;
}
export async function documentsFor(db: DbClient, orgId: string, userId: string, opts: { unopened?: boolean } = {}): Promise<MyDocument[]> {
  const { rows } = await db.query<{ id: string; kind: DocumentKind; title: string; created_at: string; opened_at: string | null }>(
    `select id, kind, title, created_at, opened_at from zt_documents where org_id = $1 and user_id = $2 ${opts.unopened ? 'and opened_at is null' : ''} order by coalesce(month, created_at::date) desc, created_at desc`,
    [orgId, userId],
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, createdAt: r.created_at, openedAt: r.opened_at }));
}

/** For the person it belongs to, which is remembered, and for those who hand documents out, which is logged. */
export async function readDocument(db: DbClient, s: Session, actor: AuditActor, id: string): Promise<{ title: string; name: string; content: Uint8Array }> {
  const { rows } = await db.query<{ user_id: string; kind: DocumentKind; title: string; name: string; content: Uint8Array | string }>(`select d.user_id, d.kind, d.title, u.name, d.content from zt_documents d join zt_users u on u.id = d.user_id where d.org_id = $1 and d.id = $2`, [s.org.id, id]);
  const r = rows[0];
  const own = r?.user_id === s.user.id;
  if (!r || (!own && !(canDistribute(s.user) && kindsOf(s.user).includes(r.kind)))) throw new ApiError(404, 'Dokument nicht gefunden.');
  if (own) await db.query(`update zt_documents set opened_at = now() where id = $1 and opened_at is null`, [id]);
  else await audit(db, actor, s.org.id, 'document.view', 'document', id, null, { user_id: r.user_id, kind: r.kind });
  const content = typeof r.content === 'string' ? Buffer.from(r.content.replace(/^\\x/, ''), 'hex') : r.content;
  return { title: r.title, name: r.name, content: new Uint8Array(content) };
}

/** One, or all of a group given by mistake: all or none. */
export async function deleteDocuments(db: Db, s: Session, actor: AuditActor, ids: string[]): Promise<number> {
  return db.tx(async (c) => {
    const { rows } = await c.query<{ id: string; user_id: string; kind: DocumentKind; month: string | null; opened_at: string | null }>(`delete from zt_documents where org_id = $1 and id = any($2::uuid[]) and kind = any($3::text[]) returning id, user_id, kind, month, opened_at`, [s.org.id, ids, kindsOf(s.user)]);
    if (rows.length !== new Set(ids).size) throw new ApiError(404, 'Dokument nicht gefunden. Bitte die Seite neu laden.');
    for (const { id, ...r } of rows) await audit(c, actor, s.org.id, 'document.delete', 'document', id, r, null);
    return rows.length;
  });
}

export interface GivenDocument {
  id: string;
  name: string;
  access: boolean;
  openedAt: string | null;
  noMail: boolean;
}
export interface GivenGroup {
  title: string;
  kind: DocumentKind;
  month: string | null;
  documents: GivenDocument[];
  /** For a month: who works here and has none. */
  without: string[];
}
/** What was handed out, newest time first. */
export async function givenDocuments(db: DbClient, s: Session, limit = 24): Promise<{ groups: GivenGroup[]; more: boolean }> {
  const { rows } = await db.query<{ id: string; title: string; kind: DocumentKind; month: string | null; opened_at: string | null; mail: string | null; sending: boolean; user_id: string } & Pick<UserRow, 'name' | 'email' | 'active' | 'role'>>(
    `with g as (select kind, month, title, max(created_at) as at from zt_documents where org_id = $1 and kind = any($2::text[]) group by kind, month, title order by coalesce(month, max(created_at)::date) desc, max(created_at) desc limit $3)
     select d.id, d.title, d.kind, d.month, d.opened_at, d.mail, d.created_at > now() - interval '15 minutes' as sending, d.user_id, u.name, u.email, u.active, u.role
       from g join zt_documents d on d.org_id = $1 and d.kind = g.kind and d.title = g.title and d.month is not distinct from g.month join zt_users u on u.id = d.user_id
      order by coalesce(g.month, g.at::date) desc, g.at desc, d.title, u.name, d.created_at`,
    [s.org.id, kindsOf(s.user), limit + 1],
  );
  const groups = new Map<string, GivenGroup & { ids: Set<string> }>();
  for (const r of rows) {
    const key = `${r.kind} ${r.month} ${r.title}`;
    const g = groups.get(key) ?? { title: r.title, kind: r.kind, month: r.month, documents: [], without: [], ids: new Set<string>() };
    g.ids.add(r.user_id);
    g.documents.push({ id: r.id, name: r.name, access: hasAccess(r), openedAt: r.opened_at, noMail: r.mail === 'failed' || r.mail === 'limit' || (r.mail === 'open' && !r.sending) });
    groups.set(key, g);
  }
  const users = await visibleUsers(db, s.user);
  const list = [...groups.values()].slice(0, limit).map(({ ids, ...g }) => {
    g.documents.sort(byName);
    const main = g.kind === 'payslip' && !g.title.includes(',');
    const { from, to } = monthRange(...((g.month ?? '2000-01').split('-').map(Number) as [number, number]));
    return { ...g, without: main ? users.filter((u) => u.role !== 'payroll' && !ids.has(u.id) && employedWithin(u.employment ?? {}, from, to)).map((u) => u.name) : [] };
  });
  return { groups: list, more: groups.size > limit };
}

