import 'server-only';
import type { DbClient } from '@/db/client';
import type { Session } from './auth';
import { correctionMail, isPrivate, type CorrectionRow } from './correction-store';
import { decidersOf } from './corrections';
import { env } from './env';
import { escapeHtml, layout, sendMail } from './mail';

/** Tells whoever can decide that somebody asks for a correction. */
export async function announceCorrection(db: DbClient, s: Session, row: CorrectionRow): Promise<void> {
  const whose = row.user_id === s.user.id ? '' : ` für ${row.user_name}`;
  const text = `${s.user.name} beantragt${whose} eine Korrektur:\n${correctionMail(row)}${isPrivate(row) ? '' : `\nGrund: ${row.reason}`}\n\nPrüfen: ${env.appUrl}/admin/freigaben`;
  for (const to of await decidersOf(db, s, row)) {
    await sendMail({ to, subject: `Korrekturantrag: ${row.user_name}`, text, html: layout('Neuer Korrekturantrag', `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`, { name: s.org.name, color: (s.org.theme as { primary?: string })?.primary }), template: 'correction_request', orgId: s.org.id });
  }
}
