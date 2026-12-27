import 'server-only';
import { de, HTML_LANG, type T } from '@/i18n/core';
import { env } from './env';
import { getDb, type DbClient } from '@/db/client';
import type { OrgRow } from './org';
import { countEvent } from './rate-limit';
import { TRIAL } from './trial';

export interface MailInput {
  /** Without an address nothing is sent. */
  to: string | null;
  subject: string;
  html: string;
  text: string;
  template: string;
  orgId?: string | null;
  attachments?: Array<{ filename: string; content: Buffer | Uint8Array }>;
  replyTo?: string;
}

type Mail = MailInput & { to: string };

export interface MailResult {
  ok: boolean;
  id?: string;
  error?: string;
  /** In demo/dev mode without provider the content is returned for display. */
  previewText?: string;
}

const lastMails: MailInput[] = [];
export function getLastMails(): MailInput[] {
  return lastMails;
}

/**
 * Anybody can register, so mails of a company on trial are limited, above all those to people outside it, and carry no
 * links to other sites. Login codes always go out; they have limits of their own and hold nothing the company typed.
 */
async function trialRules(db: DbClient, input: Mail): Promise<{ input: Mail; refused?: string }> {
  if (!input.orgId || input.template === 'login_code') return { input };
  const { rows } = await db.query<{ member: boolean }>(`select exists (select 1 from zt_users u where u.org_id = o.id and u.email = lower($2) and u.deleted_at is null) as member from zt_orgs o where o.id = $1 and o.trial_ends_at is not null`, [input.orgId, input.to]);
  if (!rows[0]) return { input };
  const cleaned = { ...input, subject: withoutLinks(input.subject), text: withoutLinks(input.text), html: withoutLinks(input.html) };
  if (input.template === 'closing') return { input: cleaned }; // only to owners who have been there, a few times a day: lib/closing.ts
  const day = 24 * 60;
  if (!rows[0].member && (await countEvent(db, `mails:outside:${input.orgId}`, { max: TRIAL.outsideMailsPerDay, windowMinutes: day }))) return { input, refused: `In der Testphase gehen höchstens ${TRIAL.outsideMailsPerDay} E-Mails pro Tag an Adressen außerhalb der Firma.` };
  if (await countEvent(db, `mails:org:${input.orgId}`, { max: TRIAL.mailsPerDay, windowMinutes: day })) return { input, refused: `In der Testphase gehen höchstens ${TRIAL.mailsPerDay} E-Mails pro Tag hinaus.` };
  return { input: cleaned };
}

/** With http or www, with a path, or with a common ending: mail programs turn all of these into links. */
const WEB = /(?:https?:\/\/|www\.)[^\s"'<>]*|(?<![\w@.-])(?:[\w-]+\.)+(?:[a-z]{2,}\/[^\s"'<>]*|(?:com|net|org|info|at|de|ch|eu|io|app|shop|online|site|xyz)(?![\w@.-]))/gi;

/** Takes out web addresses, except those of this app. */
export function withoutLinks(s: string): string {
  return s.replace(WEB, (url) => (url === env.appUrl || url.startsWith(`${env.appUrl}/`) ? url : '…'));
}

export async function sendMail(mail: MailInput): Promise<MailResult> {
  if (!mail.to) return { ok: false, error: 'Keine E-Mail-Adresse hinterlegt.' };
  const db = await getDb();
  const { input, refused } = await trialRules(db, { ...mail, to: mail.to });
  let result: MailResult;
  if (refused) {
    result = { ok: false, error: refused };
  } else if (!env.resendApiKey) {
    lastMails.unshift(input);
    if (lastMails.length > 50) lastMails.pop();
    console.info(`[mail:dev] to=${input.to} subject="${input.subject}"\n${input.text}`);
    result = { ok: true, id: 'dev', previewText: input.text };
  } else {
    try {
      const { Resend } = await import('resend');
      const resend = new Resend(env.resendApiKey);
      const res = await resend.emails.send({
        from: env.mailFrom,
        to: input.to,
        replyTo: input.replyTo || env.mailReplyTo,
        subject: input.subject,
        html: input.html,
        text: input.text,
        attachments: input.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content) })),
      });
      if (res.error) result = { ok: false, error: res.error.message };
      else result = { ok: true, id: res.data?.id };
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  await db
    .query(`insert into zt_mail_log (org_id, to_email, template, subject, status, provider_id, error) values ($1,$2,$3,$4,$5,$6,$7)`, [
      input.orgId ?? null,
      input.to,
      input.template,
      input.subject,
      result.ok ? 'sent' : 'failed',
      result.id ?? null,
      result.error ?? null,
    ])
    .catch(() => undefined);
  return result;
}

export function layout(title: string, bodyHtml: string, brand?: { name?: string; color?: string }, t: T = de, replyTo: string = env.mailReplyTo): string {
  const color = brand?.color || '#1f5f5b';
  const name = brand?.name || 'Fairhours';
  return `<!doctype html><html lang="${HTML_LANG[t.lang].slice(0, 2)}"><body style="margin:0;background:#f5f6f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827">
  <div style="max-width:560px;margin:24px auto;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e5e7eb">
    <div style="background:${color};color:#fff;padding:18px 24px;font-weight:700;font-size:18px">${escapeHtml(name)}</div>
    <div style="padding:24px;font-size:16px;line-height:1.5"><h1 style="font-size:20px;margin:0 0 12px">${escapeHtml(title)}</h1>${bodyHtml}</div>
    <div style="padding:14px 24px;color:#6b7280;font-size:12px;border-top:1px solid #e5e7eb">${escapeHtml(t('Diese Nachricht wurde automatisch von {name} gesendet. Antworten gehen an {address}.', { name, address: replyTo }))}</div>
  </div></body></html>`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/** A short text to one person, in the colours of the company. */
export async function mailTo(org: OrgRow, to: string, subject: string, title: string, text: string, template: string): Promise<boolean> {
  const theme = org.theme as { appName?: string; primary?: string } | null;
  return (await sendMail({ to, subject, text, html: layout(title, `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`, { name: theme?.appName || org.name, color: theme?.primary }), template, orgId: org.id })).ok;
}
