import { callName } from '@/domain/names';
import 'server-only';
import { de, isLang, type T } from '@/i18n/core';
import { loadT } from '@/i18n/load';
import { escapeHtml, layout, sendMail, type MailResult } from './mail';
import type { OrgRow } from './org';

/** What a mail says, asked for in one language after the other. */
export interface MailText {
  subject: string;
  title: string;
  text: string;
  /** opens `link` */
  button?: string;
}
type Reader = { email: string | null; lang?: string | null };
/** Line breaks and the two spaces between columns survive in every mail program. */
const asHtml = (text: string) => escapeHtml(text).replace(/ {2}/g, '&nbsp; ').replace(/\n/g, '<br>');

/** A mail to somebody who uses the app: in the language they chose, with the German text, which is the one that counts, below it. */
export async function mailPerson(org: OrgRow, to: Reader, template: string, say: (t: T) => MailText, more: { link?: string; replyTo?: string } = {}): Promise<MailResult> {
  const theme = org.theme as { appName?: string; primary?: string } | null;
  const t = await loadT(isLang(to.lang) ? to.lang : 'de');
  const own = say(t);
  const german = t.lang === 'de' ? null : say(de);
  const button = more.link && own.button ? `<p><a href="${escapeHtml(more.link)}" style="display:inline-block;padding:12px 18px;background:${theme?.primary || '#1f5f5b'};color:#fff;border-radius:10px;text-decoration:none;font-weight:600">${escapeHtml(own.button)}</a></p>` : '';
  return sendMail({
    to: to.email,
    subject: own.subject,
    text: german ? `${own.text}\n\n———\nDeutsch:\n\n${german.text}` : own.text,
    html: layout(own.title, `<p>${asHtml(own.text)}</p>${button}${german ? `<div lang="de" style="margin-top:20px;padding-top:12px;border-top:1px solid #e5e7eb;color:#4b5563;font-size:14px"><strong>${escapeHtml(german.title)}</strong><p>${asHtml(german.text)}</p></div>` : ''}`, { name: theme?.appName || org.name, color: theme?.primary }, t),
    template,
    orgId: org.id,
    replyTo: more.replyTo,
  });
}
/** How a mail to a person begins. */
export const hello = (name: string, t: T) => t('Hallo {name},', { name: callName(name) });
