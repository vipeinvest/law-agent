import { z } from 'zod';
import { getDb } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { contractIn } from '@/domain/stays';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { apiSession, clientIp } from '@/lib/auth';
import { withUserLock } from '@/lib/locks';
import { fmtDate } from '@/lib/format';
import { userEmployment } from '@/lib/org';
import { getUser } from '@/lib/repo';
import { insertVacationBooking, listVacationBookings, type VacationBooking } from '@/lib/vacation';

export const dynamic = 'force-dynamic';

const schema = z
  .object({ userId: z.string().uuid(), kind: z.enum(['start', 'correction']), date: isoDate, days: z.number().min(-400).max(400), note: z.string().trim().max(200).nullable().optional(), /** What it was proposed for; then it may also say that nothing changes. */ reason: z.enum(['workdays', 'unpaid']).nullable().optional() })
  .refine((b) => b.date >= '2000-01-01' && b.date <= '2100-12-31', 'Bitte das Datum prüfen.')
  .refine((b) => b.kind !== 'start' || b.date.endsWith('-01'), 'Der Stand gilt für den Ersten eines Monats.')
  .refine((b) => b.kind !== 'correction' || ((b.days !== 0 || !!b.reason) && !!b.note), 'Eine Korrektur braucht Tage und einen Grund.');

/** Vacation account of a person: the days it starts with, or a correction. */
export const POST = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const user = await getUser(db, s.org.id, b.userId);
  if (!user) throw new ApiError(404, 'Mitarbeiter nicht gefunden.');
  // the account of an earlier job can still be corrected
  const job = contractIn(userEmployment(user), b.date.slice(0, 7));
  const hired = job.startDate;
  if (hired && b.date.slice(0, 7) < hired.slice(0, 7)) throw new ApiError(400, `Eintritt ist am ${fmtDate(hired)}. Bitte ein Datum ab diesem Monat wählen.`);
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  const booking = await withUserLock(db, b.userId, async (c) => {
    if (b.kind === 'correction') {
      const later = (await listVacationBookings(c, s.org.id, [b.userId])).filter((x) => x.kind === 'start' && x.date > b.date && !(job.former && x.date > job.endDate!)).at(-1);
      if (later) throw new ApiError(409, `Der Stand vom ${fmtDate(later.date)} enthält schon alles davor. Bitte ein Datum ab diesem Tag wählen.`);
    }
    return insertVacationBooking(c, actor, s.org.id, { ...b, days: Math.round(b.days * 100) / 100, note: b.note || null, reason: b.kind === 'correction' ? b.reason : null });
  });
  return json({ booking }, { status: 201 });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const id = z.string().uuid().safeParse(new URL(req.url).searchParams.get('id'));
  if (!id.success) throw new ApiError(400, 'id erforderlich.');
  const db = await getDb();
  await db.tx(async (c) => {
    // the retention run enters what was left before it deletes a year; without that the account would start again without the days taken
    const { rows: kept } = await c.query(`select 1 from zt_vacation_bookings where org_id = $1 and id = $2 and deleted_at is null and kind = 'start' and created_by is null`, [s.org.id, id.data]);
    if (kept[0]) throw new ApiError(409, 'Dieser Stand ersetzt Jahre, die nach der Aufbewahrungsfrist gelöscht wurden. Trage stattdessen eine Korrektur ein.');
    const { rows } = await c.query<VacationBooking>(`update zt_vacation_bookings set deleted_at = now() where org_id = $1 and id = $2 and deleted_at is null returning id, user_id, kind, date, days::float8 as days, note, reason, created_at`, [s.org.id, id.data]);
    if (!rows[0]) throw new ApiError(404, 'Eintrag nicht gefunden.');
    await audit(c, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'vacation.delete', 'vacation', rows[0].id, rows[0], null);
  });
  return json({ ok: true });
});
