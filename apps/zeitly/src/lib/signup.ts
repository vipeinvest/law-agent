import 'server-only';
import { DEFAULT_OVERTIME } from '@/domain/settlement';
import { randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, DbClient } from '@/db/client';
import { cleanName, isPlainName } from '@/domain/plain-name';
import { FIRST_SITE, siteLocation, type Places } from '@/domain/places';
import { toISODate } from '@/domain/time';
import { adviserOf, type Adviser } from './adviser';
import { ApiError } from './api';
import { audit } from './audit';
import { normalizeEmail, openSession } from './auth';
import { ipBucket, isCloudflare } from './client-ip';
import { hmac, safeEqual } from './crypto';
import { env, signupOpen } from './env';
import { escapeHtml, layout, sendMail } from './mail';
import { inviteUntold } from './invite';
import type { OrgRow, UserRow } from './org';
import { countEvent, tooMany, uncountEvent, type Limit } from './rate-limit';
import { fmtDate } from './format';
import { trialEnd } from './trial';

const LIMITS = {
  ip: { max: 10, windowMinutes: 60 },
  ipDay: { max: 20, windowMinutes: 24 * 60 },
  mail: { max: 5, windowMinutes: 60 },
  mailDay: { max: 10, windowMinutes: 24 * 60 },
  adviser: { max: 40, windowMinutes: 24 * 60 },
  verifyIp: { max: 60, windowMinutes: 60 },
  all: { max: 300, windowMinutes: 24 * 60 }, // brake against mass registration from many connections
} satisfies Record<string, Limit>;
const FROM_LINE = 'Zu viele Registrierungen von diesem Internetanschluss.';
const FOR_ADDRESS = 'Zu viele Codes für diese E-Mail-Adresse angefordert.';
const CODE_MINUTES = 30;
const TRIES = 5;

export const plainName = (min: number, max: number) =>
  z
    .string()
    .max(max)
    .transform(cleanName)
    .refine((s) => s.length >= min && isPlainName(s));

export const signupSchema = z.object({
  company: plainName(2, 120),
  name: plainName(2, 120),
  email: z.string().email().max(200),
  weeklyMinutes: z.number().int().min(1200).max(2400),
  /** The team works at weekends, too. */
  weekend: z.boolean().default(false),
  /** Terms and data-processing agreement accepted, on behalf of a business. */
  accepted: z.literal(true),
  /** From the link of whoever does the wages, when they shall have access. */
  adviser: z.string().max(80).optional(),
});
export type SignupInput = z.input<typeof signupSchema>;

export function assertOpen(): void {
  if (!signupOpen()) throw new ApiError(404, 'Die Registrierung ist nicht geöffnet.');
}

/** name+x@ reaches the same person as name@. */
const mailbox = (email: string) => email.replace(/\+[^@]*@/, '@');
const codeHash = (id: string, code: string) => hmac(env.sessionSecret || 'dev', `signup:${id}:${code}`);

async function limit(db: DbClient, key: string, l: Limit, what: string): Promise<void> {
  const wait = await countEvent(db, key, l);
  if (wait) throw tooMany(what, wait);
}

/** Step 1: keeps the request and mails a code. Whether the address is already in use elsewhere changes nothing. */
export async function requestSignup(db: Db, b: SignupInput, ip: string | null): Promise<{ id: string; demoCode?: string }> {
  assertOpen();
  const email = normalizeEmail(b.email);
  if (b.adviser && !(await adviserOf(db, b.adviser))) throw new ApiError(409, 'Der Einladungslink gilt nicht mehr. Bitte die Seite neu laden. Den Zugang für die Lohnverrechnung kannst du später selbst anlegen.');
  const line = ip && !isCloudflare(ip) ? ipBucket(ip) : null;
  const box = hmac(env.sessionSecret || 'dev', `signup:${mailbox(email)}`).slice(0, 32);
  const counted: string[] = [];
  for (const [key, l, what] of [
    ...(line ? ([[`signup:ip:${line}`, LIMITS.ip, FROM_LINE], [`signup:ip-day:${line}`, LIMITS.ipDay, FROM_LINE]] as const) : []),
    [`signup:mail:${box}`, LIMITS.mail, FOR_ADDRESS],
    [`signup:day:${box}`, LIMITS.mailDay, FOR_ADDRESS],
    ['signup:all', LIMITS.all, 'Gerade registrieren sich ungewöhnlich viele Firmen.'],
  ] as const) {
    await limit(db, key, l, what);
    counted.push(key);
  }
  const id = randomUUID();
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  await db.query(`insert into zt_signups (id, email, company, name, weekly_minutes, code_hash, terms_version, ip, weekend, adviser, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + ($11 || ' minutes')::interval)`, [id, email, b.company, b.name, b.weeklyMinutes, codeHash(id, code), env.signupTermsVersion, ip, b.weekend, b.adviser ?? null, String(CODE_MINUTES)]);
  // nothing the visitor typed: the address may belong to somebody else
  const text = `Dein Code für die Registrierung bei Fairhours: ${code}\n\nDer Code ist ${CODE_MINUTES} Minuten gültig. Wenn du dich nicht registrieren wolltest, ignoriere diese Nachricht. Ohne den Code wird nichts angelegt.`;
  const sent = await sendMail({ to: email, subject: `${code} – dein Code für Fairhours`, text, html: layout('Dein Code', `<p>Hallo,</p><p>dein Code für die Registrierung:</p><p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:12px 0">${code}</p><p style="color:#6b7280">Gültig für ${CODE_MINUTES} Minuten. Wenn du dich nicht registrieren wolltest, ignoriere diese Nachricht. Ohne den Code wird nichts angelegt.</p>`), template: 'signup_code' });
  if (!sent.ok) {
    await db.query(`delete from zt_signups where id = $1`, [id]);
    await uncountEvent(db, counted);
    throw new ApiError(502, 'Der Code konnte nicht gesendet werden. Bitte prüfe die E-Mail-Adresse oder versuche es später nochmals.');
  }
  return { id, demoCode: env.demo ? code : undefined };
}

interface SignupRow {
  id: string;
  email: string;
  company: string;
  name: string;
  weekly_minutes: number;
  weekend: boolean;
  code_hash: string;
  terms_version: string;
  adviser: string | null;
}

/** Step 2: the right code creates the company with its owner and signs them in, once. */
export async function confirmSignup(db: Db, id: string, code: string, ip: string | null, userAgent: string | null): Promise<{ token: string; user: UserRow }> {
  assertOpen();
  if (ip && !isCloudflare(ip)) await limit(db, `signup:verify:${ipBucket(ip)}`, LIMITS.verifyIp, 'Zu viele Versuche von diesem Internetanschluss.');
  // counted before comparing, so parallel tries share the limit
  const { rows } = await db.query<SignupRow>(`update zt_signups set attempts = attempts + 1 where id = $1 and consumed_at is null and expires_at > now() and attempts < $2 returning *`, [id, TRIES]);
  const row = rows[0];
  if (!row) {
    const { rows: used } = await db.query(`select 1 from zt_signups where id = $1 and consumed_at is not null`, [id]);
    throw used.length ? new ApiError(409, 'Deine Firma ist schon angelegt. Bitte melde dich an.', { code: 'done' }) : new ApiError(410, 'Der Code gilt nicht mehr. Bitte fordere einen neuen an.', { code: 'expired' });
  }
  if (!safeEqual(row.code_hash, codeHash(id, code))) throw new ApiError(400, 'Der Code ist nicht korrekt.');
  // far more companies through one link in a day than anybody has clients: they get along without the account
  const flood = row.adviser ? await countEvent(db, `signup:adviser:${row.adviser}`, LIMITS.adviser) : 0;
  const created = await db.tx(async (c) => {
    const { rows: mine } = await c.query(`update zt_signups set consumed_at = now() where id = $1 and consumed_at is null returning id`, [id]);
    if (!mine.length) throw new ApiError(409, 'Deine Firma ist schon angelegt. Bitte melde dich an.', { code: 'done' });
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`signup:${mailbox(row.email)}`]);
    const { rows: earlier } = await c.query<{ name: string }>(`select name from zt_orgs where plan = 'trial' and regexp_replace(terms_accepted_by, '\\+[^@]*@', '@') = $1 and deleted_at is null`, [mailbox(row.email)]);
    if (earlier.length) throw new ApiError(409, `Für diese E-Mail-Adresse gibt es schon eine Testfirma: ${earlier[0].name}. Bitte melde dich an.`, { code: 'done' });
    const org = await createCompany(c, row);
    const { rows: users } = await c.query<UserRow>(`insert into zt_users (org_id, email, name, role, employment, invited_at) values ($1,$2,$3,'owner',$4, now()) returning *`, [org.id, row.email, row.name, JSON.stringify({ recordsTime: false, weeklyMinutes: row.weekly_minutes, trackingStart: toISODate(new Date(), org.time_zone) })]);
    await audit(c, { id: users[0].id, email: row.email, ip }, org.id, 'org.signup', 'org', org.id, null, { termsVersion: row.terms_version, trialEndsAt: org.trial_ends_at });
    const adviser = row.adviser && !flood ? await addAdviser(c, org, users[0], row, ip) : null;
    return { org, user: users[0], adviser, token: await openSession(c, users[0], ip, userAgent, 'signup') };
  });
  await tellAfterSignup(db, created.org, created.user, created.adviser, !!row.adviser);
  return created;
}

/** Whoever does the wages gets the same account as if the owner had entered it; not their own company twice. */
async function addAdviser(c: DbClient, org: OrgRow, owner: UserRow, row: SignupRow, ip: string | null): Promise<(Adviser & { account: string | null }) | null> {
  const adviser = await adviserOf(c, row.adviser!);
  if (!adviser) return null;
  if (mailbox(adviser.email) === mailbox(row.email)) return { ...adviser, account: null };
  const employment = { recordsTime: false, weeklyMinutes: row.weekly_minutes, trackingStart: toISODate(new Date(), org.time_zone) };
  const { rows } = await c.query<UserRow>(`insert into zt_users (org_id, email, name, role, employment) values ($1,$2,$3,'payroll',$4) returning *`, [org.id, adviser.email, adviser.name, JSON.stringify(employment)]);
  await c.query(`update zt_orgs set payroll_email = $2 where id = $1`, [org.id, adviser.email]);
  await audit(c, { id: owner.id, email: owner.email, ip }, org.id, 'user.create', 'user', rows[0].id, null, { name: adviser.name, email: adviser.email, role: 'payroll' });
  return { ...adviser, account: rows[0].id };
}

/** Not everybody works in an office: a kitchen, a shop or a workshop starts with a name that fits, and can be renamed. */
const FIRST_PLACES: Places = { list: [siteLocation(FIRST_SITE), 'remote', 'field'], standard: siteLocation(FIRST_SITE), former: [] };

async function createCompany(c: DbClient, row: SignupRow): Promise<OrgRow> {
  // AI helpers stay off for companies that registered themselves
  const settings = { normalWeeklyMinutes: row.weekly_minutes, ai: false, ...(row.weekend ? { weekendWork: true, defaultByRoster: true } : {}), places: FIRST_PLACES, overtimeAccount: { ...DEFAULT_OVERTIME, from: `${new Date().getUTCFullYear()}-01` }, holidayPayFrom: `${new Date().getUTCFullYear()}-01` };
  const base = slugOf(row.company);
  for (let n = RESERVED.has(base) ? 2 : 1; n < 50; n++) {
    const slug = n === 1 ? base : n < 10 ? `${base}-${n}` : `${base}-${randomInt(10_000, 100_000)}`;
    const { rows } = await c.query<OrgRow>(
      `insert into zt_orgs (slug, name, contact_email, settings, plan, trial_ends_at, terms_version, terms_accepted_at, terms_accepted_by)
       values ($1,$2,$3,$4,'trial', ${trialEnd()}, $5, now(), $3) on conflict (slug) do nothing returning *`,
      [slug, row.company, row.email, JSON.stringify(settings), row.terms_version],
    );
    if (rows[0]) return rows[0];
  }
  throw new Error('no free slug');
}

/** Some of them are looked up by short name when the server starts (seed, bootstrap). */
const RESERVED = new Set(['admin', 'api', 'app', 'demo', 'fairhours', 'firma', 'hilfe', 'login', 'malelu', 'registrieren', 'steinerfood', 'support', 'test', 'www', process.env.BOOTSTRAP_ORG_SLUG?.toLowerCase()]);
export function slugOf(company: string): string {
  const s = company
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return s.length > 1 ? s : 'firma';
}

/** The way back in for the owner, and a note for the operator. The company exists either way. */
async function tellAfterSignup(db: DbClient, org: OrgRow, user: UserRow, adviser: (Adviser & { account: string | null }) | null, wanted: boolean): Promise<void> {
  const access = adviser?.account ? `\n\n${adviser.name} (${adviser.email}) hat Zugang für die Lohnverrechnung. Entziehen kannst du ihn unter „Mitarbeiter:innen“.` : wanted && !adviser ? '\n\nDer Zugang für die Lohnverrechnung ließ sich nicht anlegen, der Einladungslink gilt nicht mehr. Du kannst ihn selbst anlegen: unter „Export“ auf „Zugang anlegen“.' : '';
  const link = `${env.appUrl}/login?org=${encodeURIComponent(org.slug)}`;
  const text = `Hallo ${user.name},\n\n${org.name} ist angelegt. Du kannst Fairhours bis ${fmtDate(toISODate(org.trial_ends_at!, org.time_zone))} kostenlos testen, dein erster Monatsabschluss ist also dabei. Danach endet der Test von selbst.\n\nSo kommst du wieder hinein:\n${link}\n\nDie ersten Schritte stehen auf deiner Startseite unter „Team“.${access}\n\nFragen? Antworte einfach auf diese E-Mail.`;
  await sendMail({ to: user.email, subject: 'Fairhours: deine Firma ist angelegt', text, html: layout('Deine Firma ist angelegt', `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`), template: 'signup_welcome', orgId: org.id });
  const note = `Neue Testfirma: ${org.name}\nKontakt: ${user.name}, ${user.email}\nTest bis: ${toISODate(org.trial_ends_at!, org.time_zone)}${adviser ? `\nEingeladen von: ${adviser.name}, ${adviser.email}` : ''}`;
  await sendMail({ to: env.operatorEmail, subject: `Neue Testfirma: ${org.name}`, text: note, html: layout('Neue Testfirma', `<p>${escapeHtml(note).replace(/\n/g, '<br>')}</p>`), template: 'signup_notice', orgId: null, replyTo: user.email ?? undefined });
  if (adviser?.account) await inviteUntold(db, org, user.name, [adviser.account]);
}
