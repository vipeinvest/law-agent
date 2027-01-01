import { callName } from '@/domain/names';
import 'server-only';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Db, DbClient } from '@/db/client';
import { ApiError } from './api';
import { audit, type AuditActor } from './audit';
import { moveProbation } from './contract-dates';
import { env } from './env';
import { hmac, randomToken } from './crypto';
import { loginSteps } from './invite';
import { escapeHtml, layout, sendMail } from './mail';
import { hello, mailPerson } from './mail-person';
import type { OrgRow, UserRow } from './org';
import { getOrgById } from './org';
import { getUser } from './repo';
import { keepYouthRecord } from './youth-register';
import { cancelOnboarding, createOnboarding, deleteFile, getFileWithContent, getOnboardingByHash, getProfile, hasSubmitted, insertFile, latestOnboarding, listFiles, lockPerson, markProfileChanged, setOnboardingStatus, upsertProfile, type FileRow, type OnboardingRow, type ProfileRow } from './repo-v2';
import { checkProfile, completeness, consentsSchema, DOC_KINDS, profileSchema, type DocKind, type Profile, type ProfileInput } from '@/domain/onboarding';
import { isYouth } from '@/domain/youth';
import { toISODate } from '@/domain/time';
import { onboardingState, type OnboardingState } from '@/domain/onboarding-state';
import { countEvent } from './rate-limit';
import { aiEnabled, extractDocument, type Extracted } from './ai';

function tokenHash(token: string): string {
  return hmac(env.sessionSecret || 'dev', `onboarding:${token}`);
}

const CLOSED = 'Der Fragebogen wurde bereits abgesendet. Änderungen bitte an die Personalverwaltung melden.';

export interface OnboardingContext {
  onboarding: OnboardingRow;
  user: UserRow;
  org: OrgRow;
  profile: ProfileRow | null;
  files: FileRow[];
}

/** After submission the link is closed: it confirms the submission and gives no access to answers or files. */
export function isClosed(status: OnboardingRow['status']): boolean {
  return status !== 'sent' && status !== 'opened';
}

export async function resolveToken(db: DbClient, token: string): Promise<OnboardingContext> {
  const ob = await getOnboardingByHash(db, tokenHash(token));
  if (!ob) throw new ApiError(404, 'Dieser Link ist ungültig.');
  if (ob.status === 'cancelled') throw new ApiError(410, 'Dieser Link gilt nicht mehr. Bitte den neuesten Link aus deiner E-Mail verwenden oder bei der Personalverwaltung nachfragen.');
  if (ob.status === 'expired' || new Date(ob.expires_at) < new Date()) {
    if (!isClosed(ob.status)) await setOnboardingStatus(db, ob.id, 'expired');
    throw new ApiError(410, ob.status === 'submitted' || ob.status === 'reviewed' ? 'Dein Fragebogen ist eingegangen. Dieser Link ist abgelaufen.' : 'Dieser Link ist abgelaufen. Bitte um einen neuen Link bitten.');
  }
  const [user, org] = await Promise.all([db.query<UserRow>(`select * from zt_users where id = $1 and deleted_at is null`, [ob.user_id]).then((r) => r.rows[0]), getOrgById(db, ob.org_id)]);
  if (!user || !org) throw new ApiError(404, 'Konto nicht gefunden.');
  if (!user.active) throw new ApiError(410, 'Dieser Link gilt nicht mehr. Bitte bei der Personalverwaltung nachfragen.');
  if (isClosed(ob.status)) return { onboarding: ob, user, org, profile: null, files: [] };
  if (ob.status === 'sent') await setOnboardingStatus(db, ob.id, 'opened');
  const [profile, files] = await Promise.all([getProfile(db, org.id, user.id), listFiles(db, org.id, user.id)]);
  return { onboarding: { ...ob, status: 'opened' }, user, org, profile, files };
}

function assertOpen(ctx: OnboardingContext): void {
  if (isClosed(ctx.onboarding.status)) throw new ApiError(409, CLOSED);
}

/** Runs a change on the questionnaire while the link is locked, so nothing slips in after (or next to) a submission. */
async function whileOpen<T>(db: Db, ctx: OnboardingContext, fn: (c: DbClient) => Promise<T>): Promise<T> {
  return db.tx(async (c) => {
    await lockPerson(c, ctx.user.id);
    const { rows } = await c.query<{ status: OnboardingRow['status'] }>(`select status from zt_onboarding where id = $1 for update`, [ctx.onboarding.id]);
    if (!rows[0] || isClosed(rows[0].status)) throw new ApiError(409, CLOSED);
    return fn(c);
  });
}

/**
 * Admin: create (or renew) the onboarding link and mail it to the employee; it replaces all earlier links.
 * Somebody who has submitted before is asked to check the answers instead of being welcomed again.
 */
export async function sendOnboardingInvite(db: Db, org: OrgRow, user: UserRow, actor: AuditActor, opts: { message?: string | null } = {}): Promise<{ link: string; onboarding: OnboardingRow }> {
  // the questionnaire asks for ID documents, so the operator has to know the company first
  if (org.trial_ends_at) throw new ApiError(403, 'Der Personalfragebogen ist in der Testphase nicht enthalten.');
  if (!user.email) throw new ApiError(400, 'Der Fragebogen geht per E-Mail hinaus. Bitte zuerst unter „Stammdaten“ eine Adresse eintragen.');
  const token = randomToken(32);
  const { ob, again } = await db.tx(async (c) => {
    if (!(await lockPerson(c, user.id))?.active) throw new ApiError(400, 'Die Person ist deaktiviert. Bitte zuerst wieder aktivieren.');
    const submittedBefore = await hasSubmitted(c, org.id, user.id);
    return { again: submittedBefore, ob: await createOnboarding(c, org.id, user.id, tokenHash(token), actor.id, 14) };
  });
  const link = `${env.appUrl}/onboarding/${token}`;
  const appName = (org.theme as { appName?: string })?.appName || org.name;
  const first = callName(user.name);
  const text = again
    ? `Hallo ${first},\n\n${org.name} hat deinen Fragebogen noch einmal geöffnet. Bitte prüfe deine Angaben, ergänze oder korrigiere sie und sende den Fragebogen wieder ab:\n\n${link}\n\nDeine bisherigen Angaben sind schon eingetragen. Der Link ist 14 Tage gültig, der alte Link gilt nicht mehr.\n${opts.message ? `\n${opts.message}\n` : ''}\nViele Grüße\n${org.name}`
    : `Hallo ${first},\n\nwillkommen bei ${org.name}! Damit deine Anmeldung bei der Sozialversicherung und die Lohnverrechnung rechtzeitig klappen, brauchen wir ein paar Angaben von dir. Das dauert etwa 10 Minuten – am besten gleich am Handy:\n\n${link}\n\nDu kannst Ausweis, e-card und Meldezettel einfach fotografieren, Felder per Spracheingabe diktieren und jederzeit unterbrechen (der Link bleibt 14 Tage gültig). Deine Daten sind verschlüsselt und nur für die Personalverwaltung und die Lohnverrechnung sichtbar.\n\nNach dem Absenden bekommst du automatisch deinen Zugang zur Zeiterfassung ${appName}.\n${opts.message ? `\n${opts.message}\n` : ''}\nViele Grüße\n${org.name}`;
  const title = again ? 'Bitte deine Angaben prüfen' : `Willkommen bei ${org.name}`;
  const sent = await sendMail({
    to: user.email,
    subject: again ? `${org.name}: bitte deine Angaben noch einmal prüfen` : `${title} – deine Angaben für die Anmeldung`,
    text,
    html: layout(title, `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p><p><a href="${link}" style="display:inline-block;padding:12px 18px;background:${(org.theme as { primary?: string })?.primary || '#1f5f5b'};color:#fff;border-radius:10px;text-decoration:none;font-weight:600">Fragebogen öffnen</a></p>`, { name: appName, color: (org.theme as { primary?: string })?.primary }),
    template: again ? 'onboarding_reopen' : 'onboarding_invite',
    orgId: org.id,
  });
  if (sent.ok) await db.query(`update zt_users set invited_at = coalesce(invited_at, now()) where id = $1`, [user.id]);
  await audit(db, actor, org.id, again ? 'onboarding.reopen' : 'onboarding.invite', 'user', user.id, null, { onboardingId: ob.id, expiresAt: ob.expires_at });
  return { link, onboarding: ob };
}

/** Admin: open a submitted questionnaire again. The person gets a new link; earlier ones end. */
export async function reopenOnboarding(db: Db, org: OrgRow, user: UserRow, actor: AuditActor, message: string | null): Promise<{ link: string; onboarding: OnboardingRow }> {
  if (!(await hasSubmitted(db, org.id, user.id))) throw new ApiError(409, 'Der Fragebogen ist nicht abgesendet und muss nicht wieder geöffnet werden.');
  return sendOnboardingInvite(db, org, user, actor, { message });
}

/** Admin: withdraw a link that was sent but is not submitted yet. */
export async function revokeOnboarding(db: Db, org: OrgRow, user: UserRow, actor: AuditActor): Promise<void> {
  await db.tx(async (c) => {
    await lockPerson(c, user.id);
    if ((await cancelOnboarding(c, org.id, user.id)) === 0) throw new ApiError(409, 'Es gibt keinen offenen Fragebogen-Link.');
    await audit(c, actor, org.id, 'onboarding.revoke', 'user', user.id, null, null);
  });
}

/** Employee: save a (partial) step. Data is merged and validated leniently until submit. */
export async function saveStep(db: Db, ctx: OnboardingContext, patch: Partial<ProfileInput>, ip: string | null): Promise<ProfileRow> {
  return whileOpen(db, ctx, async (c) => {
    const [profile, files] = [await getProfile(c, ctx.org.id, ctx.user.id), await listFiles(c, ctx.org.id, ctx.user.id)];
    const merged = deepMerge((profile?.data as Partial<ProfileInput>) ?? {}, patch);
    const docs = files.map((f) => f.kind);
    const parsed = profileSchema.safeParse(merged);
    const issues = parsed.success ? checkProfile(parsed.data, docs) : checkProfile(merged as Partial<Profile>, docs);
    if (!isDeepStrictEqual(merged, profile?.data ?? {})) await markProfileChanged(c, ctx.org.id, ctx.user.id);
    const row = await upsertProfile(c, ctx.org.id, ctx.user.id, { data: merged, completeness: completeness(merged), validation: issues });
    await audit(c, { id: ctx.user.id, email: ctx.user.email, ip }, ctx.org.id, 'onboarding.save', 'profile', ctx.user.id, null, { fields: Object.keys(patch) });
    return row;
  });
}

const MAX_FILES = 30;

export async function uploadDocument(db: Db, ctx: OnboardingContext, kind: DocKind, filename: string, mime: string, content: Uint8Array, ip: string | null): Promise<{ file: FileRow; extracted: Extracted | null; suggestions: Partial<ProfileInput> }> {
  assertOpen(ctx);
  if (!(DOC_KINDS as readonly string[]).includes(kind)) throw new ApiError(400, 'Unbekannte Dokumentart.');
  if (content.length > 8 * 1024 * 1024) throw new ApiError(400, 'Datei größer als 8 MB.');
  if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) throw new ApiError(400, 'Nur Fotos (JPEG/PNG/WebP) oder PDF.');
  if (ctx.files.length >= MAX_FILES) throw new ApiError(400, `Mehr als ${MAX_FILES} Dateien sind nicht möglich. Bitte zuerst eine entfernen.`);
  const readable = aiEnabled(ctx.org) && !(await countEvent(db, `ai:upload:${ctx.user.id}`, { max: 40, windowMinutes: 24 * 60 }));
  const sha256 = createHash('sha256').update(content).digest('hex');
  let extracted: Extracted | null = null;
  try {
    extracted = readable ? await extractDocument(kind, mime, content) : null;
  } catch (e) {
    console.warn('[onboarding] extraction failed', e instanceof Error ? e.message : e);
  }
  const file = await whileOpen(db, ctx, async (c) => {
    const row = await insertFile(c, { orgId: ctx.org.id, userId: ctx.user.id, kind, filename, mime, content, sha256, extracted, via: 'onboarding' });
    await markProfileChanged(c, ctx.org.id, ctx.user.id);
    await audit(c, { id: ctx.user.id, email: ctx.user.email, ip }, ctx.org.id, 'onboarding.upload', 'file', row.id, null, { kind, mime, size: content.length, sha256, extracted: !!extracted });
    return row;
  });
  return { file, extracted, suggestions: toSuggestions(extracted) };
}

export async function removeDocument(db: Db, ctx: OnboardingContext, id: string, ip: string | null): Promise<void> {
  assertOpen(ctx);
  if (!ctx.files.some((f) => f.id === id)) throw new ApiError(404, 'Datei nicht gefunden.');
  await whileOpen(db, ctx, async (c) => {
    await deleteFile(c, ctx.org.id, id);
    await markProfileChanged(c, ctx.org.id, ctx.user.id);
    await audit(c, { id: ctx.user.id, email: ctx.user.email, ip }, ctx.org.id, 'onboarding.file_delete', 'file', id, null, null);
  });
}

function toSuggestions(x: Extracted | null): Partial<ProfileInput> {
  if (!x) return {};
  const s: Record<string, Record<string, unknown>> = {};
  const set = (group: string, key: string, v: unknown) => {
    if (v == null || v === '') return;
    s[group] = s[group] || {};
    s[group][key] = v;
  };
  set('person', 'firstName', x.firstName);
  set('person', 'lastName', x.lastName);
  set('person', 'birthDate', x.birthDate);
  set('person', 'birthPlace', x.birthPlace);
  set('person', 'nationality', x.nationality);
  set('person', 'gender', x.gender);
  set('person', 'svNumber', x.svNumber?.replace(/\D/g, ''));
  set('contact', 'street', x.street);
  set('contact', 'zip', x.zip);
  set('contact', 'city', x.city);
  set('contact', 'country', x.country);
  set('bank', 'iban', x.iban?.replace(/\s+/g, '').toUpperCase());
  set('bank', 'bic', x.bic);
  set('employment', 'workPermitType', x.residenceTitleType);
  set('employment', 'workPermitValidUntil', x.residenceTitleType ? x.validUntil : null);
  return s as Partial<ProfileInput>;
}

export async function submitQuestionnaire(db: Db, ctx: OnboardingContext, consents: unknown, ip: string | null): Promise<{ profile: ProfileRow; issues: ReturnType<typeof checkProfile> }> {
  assertOpen(ctx);
  const result = await whileOpen(db, ctx, async (c) => {
    const parsed = profileSchema.safeParse((await getProfile(c, ctx.org.id, ctx.user.id))?.data ?? {});
    if (!parsed.success) throw new ApiError(400, 'Bitte alle Pflichtfelder ausfüllen.', parsed.error.flatten());
    const agreed = consentsSchema.safeParse(consents);
    if (!agreed.success) throw new ApiError(400, 'Bitte alle Bestätigungen setzen.', agreed.error.flatten());
    const docs = (await listFiles(c, ctx.org.id, ctx.user.id)).map((f) => f.kind);
    const issues = checkProfile(parsed.data, docs);
    const blocking = issues.filter((i) => i.severity === 'error' && !i.field.startsWith('docs.'));
    if (blocking.length) throw new ApiError(400, blocking.map((b) => b.message).join(' '), { issues: blocking });
    const profile = await upsertProfile(c, ctx.org.id, ctx.user.id, { data: parsed.data, consents: { ...agreed.data, at: new Date().toISOString(), ip }, completeness: 100, validation: issues, submitted: true });
    await setOnboardingStatus(c, ctx.onboarding.id, 'submitted');
    await cancelOnboarding(c, ctx.org.id, ctx.user.id); // no other link stays open
    // keep the user record in sync (name, employment start/hours) – only fills gaps, never overwrites admin choices silently
    const { rows: [user] } = await c.query<UserRow>(`select * from zt_users where id = $1`, [ctx.user.id]);
    const emp = (user.employment || {}) as Record<string, unknown>;
    const birthDate = parsed.data.person.birthDate;
    const newEmp = { ...emp, ...(!emp.birthDate && isYouth({ birthDate }, toISODate(new Date(), ctx.org.time_zone)) ? { birthDate } : {}), startDate: emp.startDate || parsed.data.employment.startDate, weeklyMinutes: emp.weeklyMinutes || Math.round(parsed.data.employment.weeklyHours * 60) };
    const { rows: [saved] } = await c.query<UserRow>(`update zt_users set name = $2, employment = $3, consent_at = coalesce(consent_at, now()), updated_at = now() where id = $1 returning *`, [ctx.user.id, `${parsed.data.person.firstName} ${parsed.data.person.lastName}`.trim(), JSON.stringify(newEmp)]);
    await keepYouthRecord(c, ctx.org, user, saved);
    if (saved.employment?.startDate !== user.employment?.startDate) await moveProbation(c, ctx.org, { id: ctx.user.id, email: ctx.user.email, ip }, ctx.user.id, saved.employment?.startDate);
    await audit(c, { id: ctx.user.id, email: ctx.user.email, ip }, ctx.org.id, 'onboarding.submit', 'profile', ctx.user.id, null, { completeness: 100, issues: issues.length });
    return { profile, issues };
  });
  await notifyAfterSubmit(db, ctx, result.issues);
  return result;
}

async function notifyAfterSubmit(db: DbClient, ctx: OnboardingContext, issues: ReturnType<typeof checkProfile>): Promise<void> {
  const { org, user } = ctx;
  const appName = (org.theme as { appName?: string })?.appName || org.name;
  const color = (org.theme as { primary?: string })?.primary;
  // 1) employee: access to the time tracking app
  const loginLink = `${env.appUrl}/login?org=${encodeURIComponent(org.slug)}`;
  await mailPerson(
    org,
    user,
    'onboarding_access',
    (t) => ({
      subject: t('Dein Zugang zu {app}', { app: appName }),
      title: t('Dein Zugang zu {app}', { app: appName }),
      text: [hello(user.name, t), t('danke, dein Fragebogen ist eingegangen. Ab jetzt kannst du deine Zeiten mit {app} erfassen.', { app: appName }), loginSteps(t, loginLink, user.email), t('In der App findest du unter „Profil“ deine Arbeitszeitregeln und kannst deine Aufzeichnungen jederzeit herunterladen.'), `${t('Viele Grüße')}\n${org.name}`].join('\n\n'),
      button: t('Jetzt anmelden'),
    }),
    { link: loginLink },
  );
  // 2) admins: review request
  const { rows: admins } = await db.query<{ email: string; name: string }>(`select email, name from zt_users where org_id = $1 and active and deleted_at is null and role in ('owner','admin') limit 10`, [org.id]);
  const errs = issues.filter((i) => i.severity === 'error');
  const warns = issues.filter((i) => i.severity === 'warn');
  const textAdm = `${user.name} hat den Onboarding-Fragebogen ausgefüllt.\n\nPrüfung: ${errs.length} offene Punkte, ${warns.length} Hinweise.${issues.length ? '\n' + issues.map((i) => `- [${i.severity}] ${i.message}`).join('\n') : ''}\n\nPrüfen, Personalstammblatt und ÖGK-Mindestangaben erzeugen und an die Lohnverrechnung senden:\n${env.appUrl}/admin/mitarbeiter/${user.id}?tab=onboarding\n\nWichtig: Die Anmeldung bei der ÖGK muss VOR Arbeitsantritt erfolgen (§ 33 ASVG).`;
  for (const a of admins) {
    await sendMail({ to: a.email, subject: `Onboarding abgeschlossen: ${user.name} – bitte prüfen`, text: textAdm, html: layout('Onboarding abgeschlossen', `<p>${escapeHtml(textAdm).replace(/\n/g, '<br>')}</p>`, { name: appName, color }), template: 'onboarding_submitted', orgId: org.id });
  }
}

/** Admin: mark reviewed. Also possible for changes that were not submitted, once nobody can change them any more. */
export async function markReviewed(db: Db, org: OrgRow, userId: string, actor: AuditActor): Promise<void> {
  await db.tx(async (c) => {
    await lockPerson(c, userId);
    const { state, onboarding } = await loadOnboardingForAdmin(c, org, userId);
    if (state.linkOpen) throw new ApiError(409, 'Der Fragebogen ist gerade offen. Bitte auf das Absenden warten oder zuerst den Link sperren.');
    if (!state.submittedBefore) throw new ApiError(409, 'Der Fragebogen wurde noch nicht abgesendet.');
    if (onboarding?.status === 'submitted') await setOnboardingStatus(c, onboarding.id, 'reviewed');
    await c.query(`update zt_employee_profiles set reviewed_by = $3, reviewed_at = now(), updated_at = now() where org_id = $1 and user_id = $2`, [org.id, userId, actor.id]);
    await audit(c, actor, org.id, 'onboarding.review', 'profile', userId, null, { reviewed: true });
  });
}

export async function markSentToPayroll(db: DbClient, org: OrgRow, userId: string, actor: AuditActor, to: string, attachments: string[]): Promise<void> {
  await db.query(`update zt_employee_profiles set sent_to_payroll_at = now(), updated_at = now() where org_id = $1 and user_id = $2`, [org.id, userId]);
  await audit(db, actor, org.id, 'onboarding.send_payroll', 'profile', userId, null, { to, attachments });
}

export async function loadOnboardingForAdmin(db: DbClient, org: OrgRow, userId: string): Promise<{ user: UserRow; profile: ProfileRow | null; files: FileRow[]; onboarding: OnboardingRow | null; state: OnboardingState }> {
  const user = await getUser(db, org.id, userId);
  if (!user) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  const [profile, files, onboarding, submittedBefore] = [await getProfile(db, org.id, userId), await listFiles(db, org.id, userId), await latestOnboarding(db, org.id, userId), await hasSubmitted(db, org.id, userId)];
  const state = onboardingState({ link: onboarding && { status: onboarding.status, expiresAt: onboarding.expires_at }, submittedAt: profile?.submitted_at ?? null, reviewedAt: profile?.reviewed_at ?? null, sentToPayrollAt: profile?.sent_to_payroll_at ?? null, submittedBefore });
  return { user, profile, files, onboarding, state };
}

export { getFileWithContent, aiEnabled };

function deepMerge<T extends Record<string, unknown>>(a: T, b: Partial<T>): T {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object' && out[k] && !Array.isArray(out[k])) out[k] = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    else out[k] = v;
  }
  return out as T;
}
