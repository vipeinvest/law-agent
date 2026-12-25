import { z } from 'zod';
import { getDb } from '@/db/client';
import { absenceSchema, createAbsence } from '@/lib/absences';
import { apiSession, clientIp, hasRole } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { listAbsences } from '@/lib/repo';
import { assertCanManage, managersOf } from '@/lib/team';
import { absenceLength, vacationYear } from '@/lib/vacation';
import { reportAway, reportUnfilled } from '@/lib/replacement';
import { timeOffAccount } from '@/lib/time-off';
import { toISODate } from '@/domain/time';
import { mailTo } from '@/lib/mail';
import { fmtDate, fmtDays, fmtH, isHealth, mailAbsence } from '@/lib/format';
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
  const time = b.type === 'time_comp' ? ((await timeOffAccount(db, s.org, person, toISODate(new Date(), s.org.time_zone)))?.left ?? null) : null;
  const saved = { absence: row, days, left, time };
  if (byManager) return json(saved, { status: 201 });
  const managers = await managersOf(db, person);
  // whoever runs the company alone has nobody to call
  const nobody = !managers.length && hasRole(s.user, 'admin');
  if (status === 'approved') {
    // sick leave: the manager hears of it, with the shifts that nobody covers now
    const { count, told } = b.halfDay ? { count: 0, told: false } : await reportUnfilled(db, s, b.dateFrom, b.dateTo);
    return json({ ...saved, ...(count ? { unfilled: count } : {}), ...(nobody ? {} : { told: count ? told : await reportAway(db, s, row) }) }, { status: 201 });
  }
  const text = `${s.user.name} beantragt ${mailAbsence(b.type)} von ${fmtDate(b.dateFrom)} bis ${fmtDate(b.dateTo)}${b.halfDay ? ' (halber Tag)' : ` (${fmtDays(days)})`}.${time === null ? '' : `\nAm Zeitkonto ${time < 0 ? `fehlen danach ${fmtH(-time)}` : `bleiben danach ${fmtH(time)}`}.`}${b.note && !isHealth(b.type) ? `\nNotiz: ${b.note}` : ''}\n\nFreigeben: ${env.appUrl}/admin/freigaben`;
  let told = false;
  for (const m of managers) told = (await mailTo(s.org, m.email, `Antrag: ${mailAbsence(b.type)} ${s.user.name}`, 'Neuer Abwesenheitsantrag', text, 'absence_request')) || told;
  return json({ ...saved, ...(nobody ? {} : { told }) }, { status: 201 });
});
