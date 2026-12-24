import { z } from 'zod';
import { getDb, type DbClient } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp, type Session } from '@/lib/auth';
import { correctionText, type CorrectionRow } from '@/lib/correction-store';
import { applyCorrection, previewCorrection, rejectCorrection, withdrawCorrection } from '@/lib/corrections';
import { escapeHtml, layout, sendMail } from '@/lib/mail';

export const dynamic = 'force-dynamic';

const actorOf = (s: Session) => ({ id: s.user.id, email: s.user.email, ip: clientIp() });

/** What taking the request over would change. Nothing is stored. */
export const GET = handler(async (_req, { params }) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const { months, laterClosed } = await previewCorrection(await getDb(), s, actorOf(s), params.id);
  return json({ months, laterClosed });
});

export const PATCH = handler(async (req, { params }) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, z.discriminatedUnion('decision', [z.object({ decision: z.literal('apply') }), z.object({ decision: z.literal('reject'), reason: z.string().trim().min(1).max(500) })]));
  const db = await getDb();
  if (b.decision === 'reject') {
    const row = await rejectCorrection(db, s, actorOf(s), params.id, b.reason);
    await notify(db, s, row, `wurde abgelehnt.\nGrund: ${b.reason}`);
    return json({ ok: true });
  }
  const { row, months, laterClosed } = await applyCorrection(db, s, actorOf(s), params.id);
  await notify(db, s, row, 'wurde übernommen.');
  return json({ months, laterClosed });
});

export const DELETE = handler(async (_req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  await withdrawCorrection(await getDb(), s, actorOf(s), params.id);
  return json({ ok: true });
});

/** Tells the person whose month it is, and whoever asked for them. */
async function notify(db: DbClient, s: Session, row: CorrectionRow, outcome: string): Promise<void> {
  const { rows } = await db.query<{ id: string; email: string }>(`select id, email from zt_users where org_id = $1 and id = any($2::uuid[]) and id <> $3 and active and deleted_at is null`, [s.org.id, [row.user_id, row.requested_by].filter(Boolean), s.user.id]);
  for (const u of rows) {
    const text = `${u.id === row.user_id ? 'Die Korrektur in deinem Monat' : `Die Korrektur für ${row.user_name}`} ${outcome}\n\n${correctionText(row)}`;
    await sendMail({ to: u.email, subject: 'Korrekturantrag entschieden', text, html: layout('Korrekturantrag entschieden', `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`, { name: s.org.name, color: (s.org.theme as { primary?: string })?.primary }), template: 'correction_decision', orgId: s.org.id });
  }
}
