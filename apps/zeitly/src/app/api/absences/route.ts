import { z } from 'zod';
import { getDb } from '@/db/client';
import { absenceSchema, createAbsence } from '@/lib/absences';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { listAbsences } from '@/lib/repo';
import { assertCanManage, managersOf } from '@/lib/team';
import { absenceLength, vacationYear } from '@/lib/vacation';
import { reportUnfilled } from '@/lib/replacement';
import { toISODate } from '@/domain/time';
import { sendMail, layout, escapeHtml } from '@/lib/mail';
import { ABSENCE_LABELS, fmtDate, fmtDays } from '@/lib/format';
import { env } from '@/lib/env';

export const dynamic = 'force-dynamic';

export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const url = new URL(req.url);
  const q = z.object({ from: z.string(), to: z.string(), userId: z.string().uuid().optional() }).safeParse(Object.fromEntries(url.searchParams));
  if (!q.success) return fail(400, 'from/to erforderlich.');
  const db = await getDb();
  return json({ absences: await listAbsences(db, s.org.id, (await assertCanManage(db, s, q.data.userId)).id, q.data.from, q.data.to) });
});

const schema = absenceSchema.extend({ userId: z.string().uuid().optional() });

export const POST = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const person = await assertCanManage(db, s, b.userId);
  const userId = person.id;
  const byManager = userId !== s.user.id;
  // sick leave is a notification, not a request → auto-approved; managers' own bookings are approved
  const status = byManager || b.type === 'sick' ? 'approved' : 'requested';
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  const row = await createAbsence(db, s, actor, userId, b, status);
  const days = await absenceLength(db, s.org, person, row);
  const left = b.type === 'vacation' ? (await vacationYear(db, s.org, person, Number(b.dateFrom.slice(0, 4)), toISODate(new Date(), s.org.time_zone))).left : null;
  if (status === 'approved' && !byManager && !b.halfDay) {
    const { count, told } = await reportUnfilled(db, s, b.dateFrom, b.dateTo);
    if (count) return json({ absence: row, days, left, unfilled: count, told }, { status: 201 });
  }
  if (status === 'requested') {
    // notify manager/admins
    for (const m of await managersOf(db, person)) {
      const text = `${s.user.name} beantragt ${ABSENCE_LABELS[b.type]} von ${fmtDate(b.dateFrom)} bis ${fmtDate(b.dateTo)}${b.halfDay ? ' (halber Tag)' : ` (${fmtDays(days)})`}.${b.note ? `\nNotiz: ${b.note}` : ''}\n\nFreigeben: ${env.appUrl}/admin/freigaben`;
      await sendMail({ to: m.email, subject: `Antrag: ${ABSENCE_LABELS[b.type]} ${s.user.name}`, text, html: layout('Neuer Abwesenheitsantrag', `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`, { name: s.org.name, color: (s.org.theme as { primary?: string })?.primary }), template: 'absence_request', orgId: s.org.id });
    }
  }
  return json({ absence: row, days, left }, { status: 201 });
});
