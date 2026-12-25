import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { correctionMail, isPrivate } from '@/lib/correction-store';
import { correctionSchema, decidersOf, requestCorrection } from '@/lib/corrections';
import { env } from '@/lib/env';
import { escapeHtml, layout, sendMail } from '@/lib/mail';

export const dynamic = 'force-dynamic';

/** Asks for a change in a month that is closed already. */
export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, correctionSchema);
  const db = await getDb();
  const row = await requestCorrection(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b);
  const whose = row.user_id === s.user.id ? '' : ` für ${row.user_name}`;
  const text = `${s.user.name} beantragt${whose} eine Korrektur:\n${correctionMail(row)}${isPrivate(row) ? '' : `\nGrund: ${row.reason}`}\n\nPrüfen: ${env.appUrl}/admin/freigaben`;
  for (const to of await decidersOf(db, s, row)) {
    await sendMail({ to, subject: `Korrekturantrag: ${row.user_name}`, text, html: layout('Neuer Korrekturantrag', `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`, { name: s.org.name, color: (s.org.theme as { primary?: string })?.primary }), template: 'correction_request', orgId: s.org.id });
  }
  return json({ id: row.id }, { status: 201 });
});
