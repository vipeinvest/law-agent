import { z } from 'zod';
import { getDb, type DbClient } from '@/db/client';
import { apiSession, clientIp, hasRole, type Session } from '@/lib/auth';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { endSeries, loadAbsence, removeAbsence } from '@/lib/absences';
import { decideAbsence, type AbsenceRow } from '@/lib/repo';
import { assertRangeEditable, withUserLock } from '@/lib/locks';
import { withdrawAutoBookings } from '@/lib/roster';
import { assertCanManage } from '@/lib/team';
import { assertNoOverlap } from '@/lib/vacation';
import { env } from '@/lib/env';
import type { T } from '@/i18n/core';
import { mailPerson, type MailText } from '@/lib/mail-person';
import { fmtDate, mailAbsence, fmtH } from '@/lib/format';
import { toISODate } from '@/domain/time';

export const dynamic = 'force-dynamic';

export const PATCH = handler(async (req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  if (!hasRole(s.user, 'manager')) throw new ApiError(403, 'Keine Berechtigung.');
  const { status, reason } = await parseBody(req, z.object({ status: z.enum(['approved', 'rejected']), reason: z.string().trim().max(500).optional() }));
  if (status === 'rejected' && !reason) throw new ApiError(400, 'Bitte einen Grund angeben.');
  const db = await getDb();
  const found = await loadAbsence(db, s.org.id, params.id);
  await assertCanManage(db, s, found.user_id);
  if (found.user_id === s.user.id && !hasRole(s.user, 'admin')) throw new ApiError(403, 'Eigene Anträge können nicht selbst entschieden werden.');
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  const { before, row } = await withUserLock(db, found.user_id, async (c) => {
    const current = await loadAbsence(c, s.org.id, params.id);
    // turning down a request changes no month, so a closed one does not matter
    if (current.status === 'approved' || status === 'approved') await assertRangeEditable(c, s, current.user_id, current.date_from, current.date_to);
    if (status === 'approved') await assertNoOverlap(c, s.org, { id: current.id, userId: current.user_id, dateFrom: current.date_from, dateTo: current.date_to, type: current.type, halfDay: current.half_day, minutes: current.minutes });
    const decided = await decideAbsence(c, s.org.id, params.id, s.user.id, status, status === 'rejected' ? reason : null);
    await audit(c, actor, s.org.id, `absence.${status}`, 'absence', params.id, current, decided);
    if (decided) await withdrawAutoBookings(c, s, actor, decided);
    return { before: current, row: decided };
  });
  await tell(db, s, before, (t) => {
    const [absence, own] = [mailAbsence(before.type, t), described(before, t)];
    return status === 'approved'
      ? { subject: t('{absence} genehmigt', { absence }), title: t('Antrag entschieden'), text: t('Dein Antrag wurde genehmigt: {absence}', { absence: own }) }
      : { subject: t('{absence} abgelehnt', { absence }), title: t('Antrag entschieden'), text: `${t('Dein Antrag wurde abgelehnt: {absence}', { absence: own })}\n${t('Grund: {reason}', { reason: reason ?? '' })}` };
  });
  return json({ absence: row });
});

export const DELETE = handler(async (req, { params }) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const db = await getDb();
  const found = await loadAbsence(db, s.org.id, params.id);
  await assertCanManage(db, s, found.user_id);
  if (found.status === 'requested' && found.user_id !== s.user.id) throw new ApiError(409, 'Einen Antrag bitte ablehnen, damit die Person den Grund erfährt.');
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  // every week from this day on, or only this one
  const gone = found.series && new URL(req.url).searchParams.has('series') ? await endSeries(db, s, actor, found) : [found];
  if (gone[0] === found) await removeAbsence(db, s, actor, found.user_id, params.id);
  // somebody who relies on days off has to hear that they are gone
  const ahead = gone.filter((a) => a.status === 'approved' && a.date_to >= toISODate(new Date(), s.org.time_zone));
  if (found.user_id !== s.user.id && ahead.length)
    await tell(db, s, found, (t) => ({ subject: t('{absence} entfernt', { absence: mailAbsence(found.type, t) }), title: t('Abwesenheit entfernt'), text: t('{name} hat {absence} entfernt.', { name: s.user.name, absence: ahead.length > 1 ? `${mailAbsence(found.type, t)} (${ahead.map((a) => fmtDate(a.date_from)).join(', ')})` : described(ahead[0], t) }) }));
  return json({ ok: true });
});

const described = (a: AbsenceRow, t: T) => `${mailAbsence(a.type, t)} (${a.date_from === a.date_to ? fmtDate(a.date_from) : `${fmtDate(a.date_from)} – ${fmtDate(a.date_to)}`}${a.minutes ? `, ${fmtH(a.minutes)}` : a.half_day ? `, ${t('halber Tag')}` : ''})`;

async function tell(db: DbClient, s: Session, a: AbsenceRow, say: (t: T) => MailText): Promise<void> {
  if (a.user_id === s.user.id) return;
  const { rows } = await db.query<{ email: string | null; lang: string | null }>(`select email, lang from zt_users where org_id = $1 and id = $2 and active and deleted_at is null`, [s.org.id, a.user_id]);
  if (!rows[0]?.email) return;
  await mailPerson(s.org, rows[0], 'absence_decision', (t) => {
    const said = say(t);
    return { ...said, text: `${said.text}\n\n${env.appUrl}/app/abwesenheiten` };
  });
}
